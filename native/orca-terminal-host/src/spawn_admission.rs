use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

pub const DEFAULT_MAX_HOST_TERMINALS: usize = 256;
const MAX_OVERRIDE_TERMINALS: usize = 4096;
const MAX_HOST_TERMINALS_ENV_VAR: &str = "ORCA_DAEMON_MAX_HOST_TERMINALS";
const DEFAULT_MAX_CONCURRENT_SPAWNS: usize = 4;
const DEFAULT_BURST_SPACING: Duration = Duration::from_millis(40);

pub fn resolve_max_host_terminals() -> usize {
    std::env::var(MAX_HOST_TERMINALS_ENV_VAR)
        .ok()
        .and_then(|raw| raw.trim().parse::<usize>().ok())
        .filter(|&n| (1..=MAX_OVERRIDE_TERMINALS).contains(&n))
        .unwrap_or(DEFAULT_MAX_HOST_TERMINALS)
}

struct PendingSpawn {
    id: u64,
    session_id: String,
    request_id: String,
    conn_id: u64,
    canceled: Arc<AtomicBool>,
}

struct AdmissionInner {
    next_id: u64,
    in_flight: usize,
    last_admit_at: Option<Instant>,
    pending: Vec<PendingSpawn>,
}

pub struct SpawnAdmissionController {
    enforce: bool,
    max_host_terminals: usize,
    max_concurrent_spawns: usize,
    burst_spacing: Duration,
    inner: Mutex<AdmissionInner>,
    cv: Condvar,
}

pub struct SpawnAdmissionPermit<'a> {
    controller: &'a SpawnAdmissionController,
    pending_id: u64,
    admitted: bool,
}

impl Drop for SpawnAdmissionPermit<'_> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.controller.inner.lock() {
            if self.admitted {
                guard.in_flight = guard.in_flight.saturating_sub(1);
            }
            guard.pending.retain(|p| p.id != self.pending_id);
        }
        self.controller.cv.notify_all();
    }
}

impl SpawnAdmissionController {
    pub fn new(enforce: bool, max_host_terminals: usize) -> Self {
        Self::with_limits(
            enforce,
            max_host_terminals,
            DEFAULT_MAX_CONCURRENT_SPAWNS,
            DEFAULT_BURST_SPACING,
        )
    }

    pub fn with_limits(
        enforce: bool,
        max_host_terminals: usize,
        max_concurrent_spawns: usize,
        burst_spacing: Duration,
    ) -> Self {
        Self {
            enforce,
            max_host_terminals: max_host_terminals.max(1),
            max_concurrent_spawns: max_concurrent_spawns.max(1),
            burst_spacing,
            inner: Mutex::new(AdmissionInner {
                next_id: 1,
                in_flight: 0,
                last_admit_at: None,
                pending: Vec::new(),
            }),
            cv: Condvar::new(),
        }
    }

    /// Acquire a spawn admission permit. Enforces host terminal quota in all modes and
    /// concurrency + burst pacing when `enforce` is true. Honors `cancel()` and `cancel_after_ms`.
    pub fn admit<F>(
        &self,
        session_id: &str,
        request_id: &str,
        conn_id: u64,
        cancel_after_ms: Option<u64>,
        live_session_count: F,
    ) -> Result<SpawnAdmissionPermit<'_>, String>
    where
        F: Fn() -> usize,
    {
        let canceled = Arc::new(AtomicBool::new(false));
        let deadline = cancel_after_ms.map(|ms| Instant::now() + Duration::from_millis(ms));

        let pending_id = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| "spawn admission lock poisoned".to_string())?;
            let id = guard.next_id;
            guard.next_id = guard.next_id.saturating_add(1);
            guard.pending.push(PendingSpawn {
                id,
                session_id: session_id.to_string(),
                request_id: request_id.to_string(),
                conn_id,
                canceled: Arc::clone(&canceled),
            });
            id
        };
        // Declared BEFORE `guard` so `guard` always drops before `permit::drop` re-locks `self.inner`.
        let mut permit = SpawnAdmissionPermit {
            controller: self,
            pending_id,
            admitted: false,
        };
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "spawn admission lock poisoned".to_string())?;

        loop {
            if canceled.load(Ordering::Acquire) {
                return Err("Terminal creation canceled".into());
            }
            if let Some(dl) = deadline {
                if Instant::now() >= dl {
                    return Err("Terminal creation canceled".into());
                }
            }

            let live = live_session_count();
            if live.saturating_add(guard.in_flight) >= self.max_host_terminals {
                return Err(format!(
                    "Host terminal limit reached ({}/{})",
                    live.saturating_add(guard.in_flight),
                    self.max_host_terminals
                ));
            }

            if self.enforce {
                let mut wait_for: Option<Duration> = None;
                if guard.in_flight >= self.max_concurrent_spawns {
                    wait_for = Some(Duration::from_millis(50));
                } else if (guard.in_flight > 0 || guard.pending.len() > 1)
                    && !self.burst_spacing.is_zero()
                {
                    if let Some(last) = guard.last_admit_at {
                        let elapsed = last.elapsed();
                        if elapsed < self.burst_spacing {
                            wait_for = Some(self.burst_spacing - elapsed);
                        }
                    }
                }

                if let Some(dur) = wait_for {
                    let dur = match deadline {
                        Some(dl) => dur.min(dl.saturating_duration_since(Instant::now())),
                        None => dur,
                    };
                    if dur.is_zero() {
                        return Err("Terminal creation canceled".into());
                    }
                    let (next_guard, _) = self
                        .cv
                        .wait_timeout(guard, dur)
                        .map_err(|_| "spawn admission lock poisoned".to_string())?;
                    guard = next_guard;
                    continue;
                }
            }

            guard.in_flight = guard.in_flight.saturating_add(1);
            guard.last_admit_at = Some(Instant::now());
            permit.admitted = true;
            return Ok(permit);
        }
    }

    pub fn cancel(&self, session_id: &str, request_id: Option<&str>) -> bool {
        let mut matched = false;
        if let Ok(guard) = self.inner.lock() {
            for pending in &guard.pending {
                if pending.session_id == session_id
                    && request_id.is_none_or(|rid| pending.request_id == rid)
                {
                    pending.canceled.store(true, Ordering::Release);
                    matched = true;
                }
            }
        }
        if matched {
            self.cv.notify_all();
        }
        matched
    }

    pub fn cancel_connection(&self, conn_id: u64) {
        let mut matched = false;
        if let Ok(guard) = self.inner.lock() {
            for pending in &guard.pending {
                if pending.conn_id == conn_id {
                    pending.canceled.store(true, Ordering::Release);
                    matched = true;
                }
            }
        }
        if matched {
            self.cv.notify_all();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::thread;

    #[test]
    fn enforces_host_terminal_quota_in_both_modes() {
        for enforce in [false, true] {
            let ctrl = SpawnAdmissionController::with_limits(enforce, 2, 4, Duration::ZERO);
            let live = Arc::new(AtomicUsize::new(2));
            let err = ctrl
                .admit("s-over", "req-1", 1, None, || live.load(Ordering::Acquire))
                .err()
                .expect("should refuse over host quota");
            assert!(
                err.contains("Host terminal limit reached"),
                "unexpected error: {err}"
            );
        }
    }

    #[test]
    fn cancel_wakes_waiting_enforced_spawn_immediately() {
        let ctrl = Arc::new(SpawnAdmissionController::with_limits(
            true,
            10,
            1,
            Duration::from_millis(10),
        ));
        // Hold the sole concurrency slot so the second spawn waits in admission.
        let _held = ctrl
            .admit("s-1", "req-1", 1, None, || 0)
            .expect("first permit");

        let ctrl_bg = Arc::clone(&ctrl);
        let handle = thread::spawn(move || ctrl_bg.admit("s-2", "req-2", 2, None, || 1).is_err());

        // Wait briefly until s-2 registers as pending, then cancel it.
        let mut canceled = false;
        for _ in 0..50 {
            if ctrl.cancel("s-2", Some("req-2")) {
                canceled = true;
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        assert!(canceled, "cancelCreateOrAttach should match pending s-2");
        assert!(
            !ctrl.cancel("s-nonexistent", None),
            "unknown session should return false"
        );
        assert!(
            handle.join().expect("thread join"),
            "waiting admit should fail with cancellation error"
        );
    }

    #[test]
    fn cancel_after_ms_expires_waiting_spawn() {
        let ctrl = SpawnAdmissionController::with_limits(true, 10, 1, Duration::ZERO);
        let _held = ctrl
            .admit("s-1", "req-1", 1, None, || 0)
            .expect("first permit");
        let err = ctrl
            .admit("s-2", "req-2", 1, Some(30), || 1)
            .err()
            .expect("should time out via cancel_after_ms");
        assert!(err.contains("canceled"), "unexpected error: {err}");
    }
}
