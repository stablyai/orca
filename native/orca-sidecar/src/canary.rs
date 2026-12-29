use crate::protocol::{DeliveryHealthState, NdjsonEmitter};
#[cfg(target_os = "linux")]
use inotify::{Inotify, WatchMask};
#[cfg(not(target_os = "linux"))]
use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
#[cfg(target_os = "linux")]
use std::os::fd::{AsRawFd, RawFd};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
#[cfg(target_os = "macos")]
use std::sync::mpsc;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const PROBE_INTERVAL: Duration = Duration::from_secs(15);
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const RECENT_DELIVERY_SKIP: Duration = Duration::from_secs(10);
const MAX_CONSECUTIVE_MISSES: u32 = 2;
// Match the Node watcher canary: bound persistent stalls with a crash-fuse-limited restart.
const STALL_RESTART_AFTER: Duration = Duration::from_secs(15 * 60);
// Shared with parcel-watcher-child-launch.ts so planned stall restarts do not latch Node fallback.
const CANARY_STALL_RESTART_EXIT_CODE: i32 = 2;

#[derive(Debug, PartialEq, Eq)]
enum CanaryMissAction {
    Continue,
    EmitStalled,
    Restart(Duration),
}

struct CanaryProbeState {
    misses: u32,
    health: Option<DeliveryHealthState>,
    stall_started_at: Option<Instant>,
}

impl CanaryProbeState {
    fn new() -> Self {
        Self {
            misses: 0,
            health: None,
            stall_started_at: None,
        }
    }

    fn health(&self) -> Option<DeliveryHealthState> {
        self.health
    }

    fn on_disarmed(&mut self) -> Option<DeliveryHealthState> {
        self.misses = 0;
        self.stall_started_at = None;
        if self.health == Some(DeliveryHealthState::Stalled) {
            self.health = Some(DeliveryHealthState::Unknown);
            return Some(DeliveryHealthState::Unknown);
        }
        None
    }

    fn on_delivered(&mut self) -> Option<DeliveryHealthState> {
        self.misses = 0;
        self.stall_started_at = None;
        if self.health != Some(DeliveryHealthState::Healthy) {
            self.health = Some(DeliveryHealthState::Healthy);
            return Some(DeliveryHealthState::Healthy);
        }
        None
    }

    fn on_probe_error(&mut self) -> Option<DeliveryHealthState> {
        self.misses = 0;
        self.stall_started_at = None;
        if self.health != Some(DeliveryHealthState::Unknown) {
            self.health = Some(DeliveryHealthState::Unknown);
            return Some(DeliveryHealthState::Unknown);
        }
        None
    }

    fn on_missed(&mut self, now: Instant, restart_after: Duration) -> CanaryMissAction {
        self.misses = self.misses.saturating_add(1);
        if self.misses < MAX_CONSECUTIVE_MISSES {
            return CanaryMissAction::Continue;
        }
        let started = *self.stall_started_at.get_or_insert(now);
        let stalled_for = now.saturating_duration_since(started);
        if stalled_for >= restart_after {
            return CanaryMissAction::Restart(stalled_for);
        }
        if self.health != Some(DeliveryHealthState::Stalled) {
            self.health = Some(DeliveryHealthState::Stalled);
            return CanaryMissAction::EmitStalled;
        }
        CanaryMissAction::Continue
    }
}

struct CanaryHandles {
    #[cfg(target_os = "linux")]
    wake_fd: RawFd,
    probe_handle: Option<JoinHandle<()>>,
    #[cfg(target_os = "linux")]
    reader_handle: Option<JoinHandle<()>>,
    #[cfg(not(target_os = "linux"))]
    watcher: Option<RecommendedWatcher>,
}

struct CanaryShared {
    live_subscriptions: usize,
    generation: u64,
    last_observed_gen: u64,
    probe_state: CanaryProbeState,
}

pub struct DeliveryCanary {
    shared: Arc<(Mutex<CanaryShared>, Condvar)>,
    last_delivery_ms: Arc<AtomicU64>,
    epoch: Instant,
    stop: Arc<AtomicBool>,
    emitter: NdjsonEmitter,
    handles: Mutex<CanaryHandles>,
}

pub enum CanaryStart {
    Disabled,
    Failed,
    Started(Arc<DeliveryCanary>),
}

impl DeliveryCanary {
    /// Starts the OS delivery canary if `ORCA_WATCHER_CANARY_DIR` is set and watchable.
    /// Distinguishes unconfigured (`Disabled`) from host-failed/broken (`Failed`).
    pub fn start(emitter: NdjsonEmitter) -> CanaryStart {
        if std::env::var("ORCA_WATCHER_CANARY_STATUS").ok().as_deref() == Some("failed") {
            return CanaryStart::Failed;
        }
        let Ok(dir_str) = std::env::var("ORCA_WATCHER_CANARY_DIR") else {
            return CanaryStart::Disabled;
        };
        if dir_str.trim().is_empty() {
            return CanaryStart::Disabled;
        }
        match Self::start_in_dir(PathBuf::from(dir_str), emitter) {
            Some(canary) => CanaryStart::Started(Arc::new(canary)),
            None => CanaryStart::Failed,
        }
    }

    fn start_in_dir(canary_dir: PathBuf, emitter: NdjsonEmitter) -> Option<Self> {
        // Resolve symlinked canary dirs once so Linux ONLYDIR | DONT_FOLLOW watches the real directory.
        let canary_dir = std::fs::canonicalize(&canary_dir).ok()?;
        if !canary_dir.is_dir() {
            return None;
        }
        let epoch = Instant::now();
        let shared = Arc::new((
            Mutex::new(CanaryShared {
                live_subscriptions: 0,
                generation: 0,
                last_observed_gen: 0,
                probe_state: CanaryProbeState::new(),
            }),
            Condvar::new(),
        ));
        let last_delivery_ms = Arc::new(AtomicU64::new(0));
        let canary_delivery_seq = Arc::new(AtomicU64::new(0));
        let stop = Arc::new(AtomicBool::new(false));

        #[cfg(not(target_os = "linux"))]
        let watcher = {
            let cb_delivery = last_delivery_ms.clone();
            let cb_seq = canary_delivery_seq.clone();
            let cb_shared = shared.clone();
            let cb_stop = stop.clone();
            let mut raw = RecommendedWatcher::new(
                move |res: notify::Result<Event>| {
                    if cb_stop.load(Ordering::Acquire) || res.is_err() {
                        return;
                    }
                    cb_delivery.store(elapsed_ms(epoch), Ordering::Release);
                    cb_seq.fetch_add(1, Ordering::AcqRel);
                    let (lock, cv) = &*cb_shared;
                    if let Ok(_g) = lock.lock() {
                        cv.notify_all();
                    }
                },
                Config::default(),
            )
            .ok()?;
            if raw.watch(&canary_dir, RecursiveMode::NonRecursive).is_err() {
                return None;
            }
            Some(raw)
        };

        #[cfg(target_os = "linux")]
        let (wake_fd, reader_handle) = {
            let inotify = Inotify::init().ok()?;
            let mask = WatchMask::CREATE
                | WatchMask::MODIFY
                | WatchMask::CLOSE_WRITE
                | WatchMask::ATTRIB
                | WatchMask::ONLYDIR
                | WatchMask::DONT_FOLLOW;
            if inotify.watches().add(&canary_dir, mask).is_err() {
                return None;
            }
            // SAFETY: creates an owned non-blocking close-on-exec eventfd for teardown wakeup.
            let wfd = unsafe { libc::eventfd(0, libc::EFD_NONBLOCK | libc::EFD_CLOEXEC) };
            if wfd < 0 {
                return None;
            }
            let r_stop = stop.clone();
            let r_delivery = last_delivery_ms.clone();
            let r_seq = canary_delivery_seq.clone();
            let r_shared = shared.clone();
            let handle = match thread::Builder::new()
                .name("orca-canary-rx".into())
                .spawn(move || {
                    run_linux_canary_reader(
                        inotify,
                        wfd,
                        epoch,
                        r_stop,
                        r_delivery,
                        r_seq,
                        r_shared,
                    );
                }) {
                Ok(h) => h,
                Err(_) => {
                    // SAFETY: wfd was just created and no reader thread owns it.
                    unsafe {
                        libc::close(wfd);
                    }
                    return None;
                }
            };
            (wfd, Some(handle))
        };

        let p_shared = shared.clone();
        let p_delivery = last_delivery_ms.clone();
        let p_seq = canary_delivery_seq.clone();
        let p_stop = stop.clone();
        let p_emitter = emitter.clone();
        let probe_handle = match thread::Builder::new()
            .name("orca-canary".into())
            .spawn(move || {
                run_canary_loop(
                    canary_dir,
                    epoch,
                    p_shared,
                    p_delivery,
                    p_seq,
                    p_stop,
                    p_emitter,
                );
            }) {
            Ok(h) => Some(h),
            Err(_) => {
                stop.store(true, Ordering::Release);
                #[cfg(target_os = "linux")]
                {
                    let val: u64 = 1;
                    // SAFETY: wake_fd is a valid eventfd.
                    unsafe {
                        libc::write(
                            wake_fd,
                            (&val as *const u64).cast(),
                            std::mem::size_of::<u64>(),
                        );
                    }
                    if let Some(h) = reader_handle {
                        let _ = h.join();
                    }
                    // SAFETY: wake_fd is owned by this function and reader has exited.
                    unsafe {
                        libc::close(wake_fd);
                    }
                }
                return None;
            }
        };

        Some(Self {
            shared,
            last_delivery_ms,
            epoch,
            stop,
            emitter,
            handles: Mutex::new(CanaryHandles {
                #[cfg(target_os = "linux")]
                wake_fd,
                probe_handle,
                #[cfg(target_os = "linux")]
                reader_handle,
                #[cfg(not(target_os = "linux"))]
                watcher,
            }),
        })
    }

    pub fn note_subscription_added(&self) {
        let (lock, cv) = &*self.shared;
        if let Ok(mut guard) = lock.lock() {
            let prev = guard.live_subscriptions;
            guard.live_subscriptions = prev.saturating_add(1);
            if prev == 0 {
                cv.notify_all();
            }
        }
    }

    pub fn note_subscription_removed(&self) {
        let (lock, cv) = &*self.shared;
        if let Ok(mut guard) = lock.lock() {
            if guard.live_subscriptions == 0 {
                return;
            }
            guard.live_subscriptions -= 1;
            if guard.live_subscriptions == 0 {
                // Atomically bump generation and reset miss/stall state so an immediate rearm
                // between probes never inherits stale misses from the disarmed generation.
                guard.generation = guard.generation.wrapping_add(1);
                if let Some(next) = guard.probe_state.on_disarmed() {
                    self.emitter.set_canary_health(next);
                }
                cv.notify_all();
            }
        }
    }

    pub fn note_native_delivery(&self) {
        self.last_delivery_ms
            .store(elapsed_ms(self.epoch), Ordering::Release);
    }

    pub fn shutdown(&self) {
        self.stop.store(true, Ordering::Release);
        {
            let (lock, cv) = &*self.shared;
            if let Ok(_g) = lock.lock() {
                cv.notify_all();
            }
        }
        let Ok(mut handles) = self.handles.lock() else {
            return;
        };
        #[cfg(not(target_os = "linux"))]
        {
            handles.watcher = None;
        }
        #[cfg(target_os = "linux")]
        {
            if handles.wake_fd >= 0 {
                let val: u64 = 1;
                // SAFETY: wake_fd is a live eventfd owned by DeliveryCanary.
                unsafe {
                    libc::write(
                        handles.wake_fd,
                        (&val as *const u64).cast::<libc::c_void>(),
                        std::mem::size_of::<u64>(),
                    );
                }
            }
            if let Some(handle) = handles.reader_handle.take() {
                let _ = handle.join();
            }
            if handles.wake_fd >= 0 {
                // SAFETY: reader_handle has exited; closing owned eventfd.
                unsafe {
                    libc::close(handles.wake_fd);
                }
                handles.wake_fd = -1;
            }
        }
        if let Some(handle) = handles.probe_handle.take() {
            let _ = handle.join();
        }
    }
}

fn elapsed_ms(epoch: Instant) -> u64 {
    (epoch.elapsed().as_millis().min(u64::MAX as u128) as u64).max(1)
}

#[cfg(target_os = "linux")]
fn run_linux_canary_reader(
    mut inotify: Inotify,
    wake_fd: RawFd,
    epoch: Instant,
    stop: Arc<AtomicBool>,
    last_delivery_ms: Arc<AtomicU64>,
    canary_delivery_seq: Arc<AtomicU64>,
    shared: Arc<(Mutex<CanaryShared>, Condvar)>,
) {
    let fd = inotify.as_raw_fd();
    let mut buf = [0u8; 4096];
    while !stop.load(Ordering::Acquire) {
        let mut pfds = [
            libc::pollfd {
                fd,
                events: libc::POLLIN,
                revents: 0,
            },
            libc::pollfd {
                fd: wake_fd,
                events: libc::POLLIN,
                revents: 0,
            },
        ];
        // SAFETY: pfds is a valid 2-element array of live fds.
        let ready = unsafe { libc::poll(pfds.as_mut_ptr(), 2, -1) };
        if ready < 0 {
            if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            break;
        }
        if stop.load(Ordering::Acquire) || (pfds[1].revents & libc::POLLIN) != 0 {
            break;
        }
        if (pfds[0].revents & (libc::POLLERR | libc::POLLNVAL)) != 0 {
            break;
        }
        if (pfds[0].revents & libc::POLLIN) != 0 {
            match inotify.read_events(&mut buf) {
                Ok(_) => {
                    last_delivery_ms.store(elapsed_ms(epoch), Ordering::Release);
                    canary_delivery_seq.fetch_add(1, Ordering::AcqRel);
                    let (lock, cv) = &*shared;
                    if let Ok(_g) = lock.lock() {
                        cv.notify_all();
                    }
                }
                Err(err)
                    if matches!(
                        err.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::Interrupted
                    ) => {}
                Err(_) => break,
            }
        }
    }
}

fn run_canary_loop(
    canary_dir: PathBuf,
    epoch: Instant,
    shared: Arc<(Mutex<CanaryShared>, Condvar)>,
    last_delivery_ms: Arc<AtomicU64>,
    canary_delivery_seq: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
    emitter: NdjsonEmitter,
) {
    let probe_path = canary_dir.join("orca-sidecar-canary.probe");
    let mut seq: u64 = 0;
    #[cfg(target_os = "macos")]
    let mut fresh_stream: Option<mpsc::Receiver<()>> = None;
    #[cfg(target_os = "macos")]
    let mut last_miss_seq: Option<u64> = None;
    let (lock, cv) = &*shared;

    while !stop.load(Ordering::Acquire) {
        let (gen_before, is_healthy) = {
            let Ok(mut guard) = lock.lock() else {
                return;
            };
            if guard.live_subscriptions == 0 {
                if let Some(next) = guard.probe_state.on_disarmed() {
                    emitter.set_canary_health(next);
                }
                if !stop.load(Ordering::Acquire) && guard.live_subscriptions == 0 {
                    let _ = cv.wait_timeout(guard, PROBE_INTERVAL);
                }
                continue;
            }
            if guard.generation != guard.last_observed_gen {
                guard.last_observed_gen = guard.generation;
                if let Some(next) = guard.probe_state.on_disarmed() {
                    emitter.set_canary_health(next);
                }
            }
            (
                guard.generation,
                guard.probe_state.health() == Some(DeliveryHealthState::Healthy),
            )
        };

        let now_ms = elapsed_ms(epoch);
        let last_ms = last_delivery_ms.load(Ordering::Acquire);
        // If real native events recently proved delivery and we are already healthy, skip disk write.
        if is_healthy
            && last_ms > 0
            && now_ms.saturating_sub(last_ms) < RECENT_DELIVERY_SKIP.as_millis() as u64
        {
            if let Ok(guard) = lock.lock() {
                if !stop.load(Ordering::Acquire) {
                    let _ = cv.wait_timeout(guard, PROBE_INTERVAL);
                }
            }
            continue;
        }

        seq = seq.wrapping_add(1);
        let before_seq = canary_delivery_seq.load(Ordering::Acquire);
        let before_ms = last_delivery_ms.load(Ordering::Acquire);
        if std::fs::write(&probe_path, seq.to_string()).is_err() {
            // Do not keep advertising obsolete `healthy` when the canary probe cannot write.
            if let Ok(mut guard) = lock.lock() {
                if guard.live_subscriptions > 0 && guard.generation == gen_before {
                    if let Some(next) = guard.probe_state.on_probe_error() {
                        emitter.set_canary_health(next);
                    }
                }
                if !stop.load(Ordering::Acquire) {
                    let _ = cv.wait_timeout(guard, PROBE_INTERVAL);
                }
            }
            continue;
        }

        let deadline = Instant::now() + PROBE_TIMEOUT;
        let mut delivered = false;
        while !stop.load(Ordering::Acquire) {
            let Ok(guard) = lock.lock() else {
                return;
            };
            if canary_delivery_seq.load(Ordering::Acquire) > before_seq
                || last_delivery_ms.load(Ordering::Acquire) > before_ms
            {
                delivered = true;
                break;
            }
            if stop.load(Ordering::Acquire)
                || guard.live_subscriptions == 0
                || guard.generation != gen_before
            {
                break;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let _ = cv.wait_timeout(guard, remaining);
        }

        if stop.load(Ordering::Acquire) {
            break;
        }
        #[cfg(target_os = "macos")]
        let restart_after = if delivered
            || delivered_late(&mut last_miss_seq, canary_delivery_seq.load(Ordering::Acquire))
        {
            fresh_stream = None;
            STALL_RESTART_AFTER
        } else if fresh_stream_delivered(&mut fresh_stream, &canary_dir) {
            Duration::ZERO
        } else {
            STALL_RESTART_AFTER
        };
        #[cfg(not(target_os = "macos"))]
        let restart_after = STALL_RESTART_AFTER;
        // Check generation AND publish health atomically under the shared lock so disarm/rearm
        // races can never publish a stale generation's result or leak misses across generations.
        let restart_after_secs: Option<u64> = {
            let Ok(mut guard) = lock.lock() else {
                return;
            };
            if guard.live_subscriptions == 0 || guard.generation != gen_before {
                continue;
            }
            if delivered {
                if let Some(next) = guard.probe_state.on_delivered() {
                    emitter.set_canary_health(next);
                }
                None
            } else {
                match guard
                    .probe_state
                    .on_missed(Instant::now(), restart_after)
                {
                    CanaryMissAction::Continue => None,
                    CanaryMissAction::EmitStalled => {
                        emitter.set_canary_health(DeliveryHealthState::Stalled);
                        None
                    }
                    CanaryMissAction::Restart(stalled_for) => Some(stalled_for.as_secs()),
                }
            }
        };
        if let Some(secs) = restart_after_secs {
            let _ = std::fs::remove_file(&probe_path);
            let Ok(guard) = lock.lock() else {
                return;
            };
            if !stop.load(Ordering::Acquire)
                && guard.live_subscriptions > 0
                && guard.generation == gen_before
            {
                eprintln!(
                    "[orca-sidecar] event delivery wedged (stalled for {secs}s); restarting watcher process"
                );
                std::process::exit(CANARY_STALL_RESTART_EXIT_CODE);
            }
            continue;
        }

        if let Ok(guard) = lock.lock() {
            if !stop.load(Ordering::Acquire) {
                let _ = cv.wait_timeout(guard, PROBE_INTERVAL);
            }
        }
    }
    let _ = std::fs::remove_file(&probe_path);
    let _ = std::fs::remove_file(canary_dir.join("orca-sidecar-canary.new"));
}

/// Whether the old stream delivered anything since the last miss: then it is slow, not dead.
#[cfg(target_os = "macos")]
fn delivered_late(last_miss_seq: &mut Option<u64>, seq: u64) -> bool {
    last_miss_seq.replace(seq).is_some_and(|last| last != seq)
}

/// Streams opened before macOS restarted its file event service stay silent for good, so a new
/// stream that delivers proves this process must restart. Polls one attempt at a time on its own
/// thread, because opening a stream blocks until the service answers.
#[cfg(target_os = "macos")]
fn fresh_stream_delivered(
    pending: &mut Option<mpsc::Receiver<()>>,
    canary_dir: &std::path::Path,
) -> bool {
    match pending.as_ref().map(mpsc::Receiver::try_recv) {
        Some(Ok(())) => return true,
        Some(Err(mpsc::TryRecvError::Empty)) => return false,
        Some(Err(mpsc::TryRecvError::Disconnected)) | None => {}
    }
    let (done, receiver) = mpsc::channel();
    let dir = canary_dir.to_path_buf();
    let spawned = thread::Builder::new()
        .name("orca-canary-new".into())
        .spawn(move || {
            let (tx, rx) = mpsc::channel();
            let on_event = move |res: notify::Result<Event>| {
                if res.is_ok() {
                    let _ = tx.send(());
                }
            };
            let Ok(mut watcher) = RecommendedWatcher::new(on_event, Config::default()) else {
                return;
            };
            if watcher.watch(&dir, RecursiveMode::NonRecursive).is_ok()
                && std::fs::write(dir.join("orca-sidecar-canary.new"), "").is_ok()
                && rx.recv_timeout(PROBE_TIMEOUT).is_ok()
            {
                let _ = done.send(());
            }
        });
    *pending = spawned.is_ok().then_some(receiver);
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persistent_stall_emits_stalled_then_triggers_restart() {
        let mut state = CanaryProbeState::new();
        let t0 = Instant::now();

        assert_eq!(
            state.on_missed(t0, STALL_RESTART_AFTER),
            CanaryMissAction::Continue
        );
        assert_eq!(
            state.on_missed(t0 + Duration::from_secs(20), STALL_RESTART_AFTER),
            CanaryMissAction::EmitStalled
        );
        assert_eq!(state.health(), Some(DeliveryHealthState::Stalled));

        // Still below restart threshold: stay stalled without duplicate emissions.
        assert_eq!(
            state.on_missed(
                t0 + Duration::from_secs(20) + Duration::from_secs(600),
                STALL_RESTART_AFTER
            ),
            CanaryMissAction::Continue
        );

        // Once STALL_RESTART_AFTER elapses since stall start, trigger restart.
        let restart_at = t0 + Duration::from_secs(20) + STALL_RESTART_AFTER;
        assert_eq!(
            state.on_missed(restart_at, STALL_RESTART_AFTER),
            CanaryMissAction::Restart(STALL_RESTART_AFTER)
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_late_stream_is_not_taken_for_a_dead_one() {
        let mut last_miss_seq = None;
        assert!(!delivered_late(&mut last_miss_seq, 7));
        assert!(delivered_late(&mut last_miss_seq, 8));
        assert!(!delivered_late(&mut last_miss_seq, 8));
    }

    #[test]
    fn recovery_and_disarm_reset_stall_timer() {
        let mut state = CanaryProbeState::new();
        let t0 = Instant::now();

        assert_eq!(
            state.on_missed(t0, STALL_RESTART_AFTER),
            CanaryMissAction::Continue
        );
        assert_eq!(
            state.on_missed(t0 + Duration::from_secs(20), STALL_RESTART_AFTER),
            CanaryMissAction::EmitStalled
        );
        assert_eq!(state.on_delivered(), Some(DeliveryHealthState::Healthy));
        assert_eq!(state.on_delivered(), None);

        // A later stall gets a fresh restart window.
        let t1 = t0 + STALL_RESTART_AFTER + Duration::from_secs(60);
        assert_eq!(
            state.on_missed(t1, STALL_RESTART_AFTER),
            CanaryMissAction::Continue
        );
        assert_eq!(
            state.on_missed(t1 + Duration::from_secs(20), STALL_RESTART_AFTER),
            CanaryMissAction::EmitStalled
        );

        // Disarming while stalled clears stall state to unknown and resets the timer.
        assert_eq!(state.on_disarmed(), Some(DeliveryHealthState::Unknown));
        assert_eq!(state.on_disarmed(), None);
        assert_eq!(state.health(), Some(DeliveryHealthState::Unknown));
    }
}
