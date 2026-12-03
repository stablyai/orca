#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::time::Duration;

const REQUIRED_CONSECUTIVE_REJECTIONS: u32 = 3;
const DEFAULT_MIN_REJECTION_SPAN: Duration = Duration::from_secs(30);
const DEFAULT_SLEEP_GAP_THRESHOLD: Duration = Duration::from_secs(45);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoginProbeOutcome {
    Accepted,
    Rejected,
    Inconclusive,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResolverStatus {
    Healthy,
    Unhealthy,
    TransientError,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WatchDecision {
    Continue,
    Retire,
}

/// Pure state machine matching `MacosLoginSessionDeathWatch` invariants:
/// - Requires prior arming via a conclusive `Accepted` PAM probe.
/// - Resets rejection accumulation after sleep / App Nap wall-clock gaps.
/// - Never retires on inconclusive probes or transient resolver errors.
/// - Requires sustained conclusive PAM rejections across a minimum span plus confirmed unhealthy resolver.
pub struct LoginSessionWatchMachine {
    armed: bool,
    last_verdict_accepted: bool,
    consecutive_rejections: u32,
    first_rejection_elapsed_ms: Option<u64>,
    min_rejection_span_ms: u64,
    sleep_gap_threshold_ms: u64,
}

impl LoginSessionWatchMachine {
    pub fn new(min_rejection_span: Duration, sleep_gap_threshold: Duration) -> Self {
        Self {
            armed: false,
            last_verdict_accepted: false,
            consecutive_rejections: 0,
            first_rejection_elapsed_ms: None,
            min_rejection_span_ms: min_rejection_span.as_millis() as u64,
            sleep_gap_threshold_ms: sleep_gap_threshold.as_millis() as u64,
        }
    }

    pub fn with_defaults() -> Self {
        Self::new(DEFAULT_MIN_REJECTION_SPAN, DEFAULT_SLEEP_GAP_THRESHOLD)
    }

    /// True when the last PAM probe succeeded, so periodic polls can short-circuit on a healthy resolver
    /// instead of spawning `login(1)` on every tick.
    pub fn can_short_circuit_on_healthy_resolver(&self) -> bool {
        self.last_verdict_accepted
    }

    /// Reset rejection window if a sleep/App Nap wall-clock jump occurred between ticks.
    pub fn observe_gap(&mut self, gap_ms: u64) {
        if self.consecutive_rejections > 0 && gap_ms > self.sleep_gap_threshold_ms {
            self.consecutive_rejections = 0;
            self.first_rejection_elapsed_ms = None;
        }
    }

    pub fn observe_probe(
        &mut self,
        now_ms: u64,
        outcome: LoginProbeOutcome,
        resolver: ResolverStatus,
    ) -> WatchDecision {
        match outcome {
            LoginProbeOutcome::Inconclusive => WatchDecision::Continue,
            LoginProbeOutcome::Accepted => {
                self.armed = true;
                self.last_verdict_accepted = true;
                self.consecutive_rejections = 0;
                self.first_rejection_elapsed_ms = None;
                WatchDecision::Continue
            }
            LoginProbeOutcome::Rejected => {
                self.last_verdict_accepted = false;
                if !self.armed {
                    return WatchDecision::Continue;
                }
                let first = *self.first_rejection_elapsed_ms.get_or_insert(now_ms);
                self.consecutive_rejections = self.consecutive_rejections.saturating_add(1);
                if self.consecutive_rejections < REQUIRED_CONSECUTIVE_REJECTIONS {
                    return WatchDecision::Continue;
                }
                if now_ms.saturating_sub(first) < self.min_rejection_span_ms {
                    // Hold at threshold - 1 until the minimum observation span elapses.
                    self.consecutive_rejections = REQUIRED_CONSECUTIVE_REJECTIONS - 1;
                    return WatchDecision::Continue;
                }
                if resolver != ResolverStatus::Unhealthy {
                    self.consecutive_rejections = REQUIRED_CONSECUTIVE_REJECTIONS - 1;
                    return WatchDecision::Continue;
                }
                WatchDecision::Retire
            }
        }
    }
}

#[cfg(target_os = "macos")]
pub fn check_macos_resolver_status() -> ResolverStatus {
    let mut pwd = std::mem::MaybeUninit::<libc::passwd>::zeroed();
    let mut result: *mut libc::passwd = std::ptr::null_mut();
    let mut buf = vec![0u8; 4096];
    // SAFETY: `pwd` and `buf` are valid writable buffers sized by `buf.len()`, and `result` is a valid out-pointer for POSIX `getpwuid_r`.
    let rc = unsafe {
        libc::getpwuid_r(
            libc::geteuid(),
            pwd.as_mut_ptr(),
            buf.as_mut_ptr().cast::<libc::c_char>(),
            buf.len(),
            &mut result,
        )
    };
    if rc == 0 {
        if !result.is_null() {
            return ResolverStatus::Healthy;
        }
        return ResolverStatus::Unhealthy;
    }
    match rc {
        libc::EINTR | libc::EMFILE | libc::ENFILE | libc::ENOMEM | libc::ERANGE | libc::EIO => {
            ResolverStatus::TransientError
        }
        _ => ResolverStatus::Unhealthy,
    }
}

#[cfg(target_os = "macos")]
pub fn run_macos_login_pam_probe() -> LoginProbeOutcome {
    use std::path::Path;
    use std::process::{Command, Stdio};
    use std::time::Instant;

    const EXPECT_PATH: &str = "/usr/bin/expect";
    const MARKER: &str = "ORCA_LOGIN_PREFLIGHT_OK";
    const EXPECT_SCRIPT: &str = "log_user 1; \
        spawn -noecho /usr/bin/login -flpq $env(ORCA_LOGIN_PROBE_USERNAME) /usr/bin/printf ORCA_LOGIN_PREFLIGHT_OK; \
        trap {catch {exec /bin/kill -KILL [exp_pid]}; exit 1} SIGTERM; \
        send \"\\004\"; expect eof; wait; exit 0";

    if !Path::new(EXPECT_PATH).exists() {
        return LoginProbeOutcome::Inconclusive;
    }
    let Some(username) = std::env::var("USER")
        .ok()
        .or_else(|| std::env::var("LOGNAME").ok())
        .filter(|u| !u.trim().is_empty())
    else {
        return LoginProbeOutcome::Inconclusive;
    };

    let mut child = match Command::new(EXPECT_PATH)
        .args(["-c", EXPECT_SCRIPT])
        .env("ORCA_LOGIN_PROBE_USERNAME", username)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(c) => c,
        Err(_) => return LoginProbeOutcome::Inconclusive,
    };

    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return LoginProbeOutcome::Inconclusive;
                }
                let mut stdout = String::new();
                if let Some(out) = child.stdout.take() {
                    use std::io::Read;
                    let _ = out.take(64 * 1024).read_to_string(&mut stdout);
                }
                return if stdout.contains(MARKER) {
                    LoginProbeOutcome::Accepted
                } else {
                    LoginProbeOutcome::Rejected
                };
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return LoginProbeOutcome::Inconclusive;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return LoginProbeOutcome::Inconclusive;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unarmed_watcher_never_retires() {
        let mut m = LoginSessionWatchMachine::new(Duration::from_secs(10), Duration::from_secs(30));
        for i in 0..5 {
            assert_eq!(
                m.observe_probe(i * 10_000, LoginProbeOutcome::Rejected, ResolverStatus::Unhealthy),
                WatchDecision::Continue
            );
        }
    }

    #[test]
    fn sleep_gap_resets_rejection_window() {
        let mut m = LoginSessionWatchMachine::new(Duration::from_secs(10), Duration::from_secs(30));
        assert_eq!(
            m.observe_probe(0, LoginProbeOutcome::Accepted, ResolverStatus::Healthy),
            WatchDecision::Continue
        );
        assert_eq!(
            m.observe_probe(5_000, LoginProbeOutcome::Rejected, ResolverStatus::Unhealthy),
            WatchDecision::Continue
        );
        assert_eq!(
            m.observe_probe(10_000, LoginProbeOutcome::Rejected, ResolverStatus::Unhealthy),
            WatchDecision::Continue
        );
        // Simulate laptop sleep / App Nap wall-clock jump.
        m.observe_gap(60_000);
        // Next rejection must start a fresh count instead of retiring immediately.
        assert_eq!(
            m.observe_probe(70_000, LoginProbeOutcome::Rejected, ResolverStatus::Unhealthy),
            WatchDecision::Continue
        );
    }

    #[test]
    fn inconclusive_and_transient_resolver_errors_preserve_ptys() {
        let mut m = LoginSessionWatchMachine::new(Duration::from_secs(10), Duration::from_secs(30));
        m.observe_probe(0, LoginProbeOutcome::Accepted, ResolverStatus::Healthy);
        for i in 1..=5 {
            assert_eq!(
                m.observe_probe(
                    i * 10_000,
                    LoginProbeOutcome::Inconclusive,
                    ResolverStatus::Unhealthy
                ),
                WatchDecision::Continue
            );
        }
        assert_eq!(
            m.observe_probe(60_000, LoginProbeOutcome::Rejected, ResolverStatus::TransientError),
            WatchDecision::Continue
        );
        assert_eq!(
            m.observe_probe(70_000, LoginProbeOutcome::Rejected, ResolverStatus::TransientError),
            WatchDecision::Continue
        );
        assert_eq!(
            m.observe_probe(80_000, LoginProbeOutcome::Rejected, ResolverStatus::TransientError),
            WatchDecision::Continue
        );
        // Only once resolver is explicitly unhealthy does the sustained rejection retire.
        assert_eq!(
            m.observe_probe(90_000, LoginProbeOutcome::Rejected, ResolverStatus::Unhealthy),
            WatchDecision::Retire
        );
    }
}
