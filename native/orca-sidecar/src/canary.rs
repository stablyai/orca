use crate::protocol::{NdjsonEmitter, WatcherToHostMessage};
#[cfg(target_os = "linux")]
use inotify::{Inotify, WatchMask};
#[cfg(not(target_os = "linux"))]
use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
#[cfg(target_os = "linux")]
use std::os::fd::{AsRawFd, RawFd};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const PROBE_INTERVAL: Duration = Duration::from_secs(15);
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const RECENT_DELIVERY_SKIP: Duration = Duration::from_secs(10);
const MAX_CONSECUTIVE_MISSES: u32 = 2;

struct CanaryHandles {
    #[cfg(target_os = "linux")]
    wake_fd: RawFd,
    probe_handle: Option<JoinHandle<()>>,
    #[cfg(target_os = "linux")]
    reader_handle: Option<JoinHandle<()>>,
    #[cfg(not(target_os = "linux"))]
    watcher: Option<RecommendedWatcher>,
}

pub struct DeliveryCanary {
    live_subscriptions: Arc<AtomicUsize>,
    last_delivery_ms: Arc<AtomicU64>,
    epoch: Instant,
    stop: Arc<AtomicBool>,
    wake: Arc<(Mutex<()>, Condvar)>,
    handles: Mutex<CanaryHandles>,
}

impl DeliveryCanary {
    /// Starts the OS delivery canary if `ORCA_WATCHER_CANARY_DIR` is set and watchable.
    /// Returns `None` when no canary directory is configured (standalone CLI/test mode).
    pub fn start(emitter: NdjsonEmitter) -> Option<Self> {
        let dir_str = std::env::var("ORCA_WATCHER_CANARY_DIR").ok()?;
        let canary_dir = PathBuf::from(dir_str);
        if !canary_dir.is_dir() {
            return None;
        }
        let epoch = Instant::now();
        let live_subscriptions = Arc::new(AtomicUsize::new(0));
        let last_delivery_ms = Arc::new(AtomicU64::new(0));
        let canary_delivery_seq = Arc::new(AtomicU64::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let wake = Arc::new((Mutex::new(()), Condvar::new()));

        #[cfg(not(target_os = "linux"))]
        let watcher = {
            let cb_delivery = last_delivery_ms.clone();
            let cb_seq = canary_delivery_seq.clone();
            let cb_wake = wake.clone();
            let cb_stop = stop.clone();
            let mut raw = RecommendedWatcher::new(
                move |res: notify::Result<Event>| {
                    if cb_stop.load(Ordering::Acquire) || res.is_err() {
                        return;
                    }
                    cb_delivery.store(elapsed_ms(epoch), Ordering::Release);
                    cb_seq.fetch_add(1, Ordering::AcqRel);
                    let (lock, cv) = &*cb_wake;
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
                | WatchMask::ATTRIB;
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
            let r_wake = wake.clone();
            let handle = match thread::Builder::new()
                .name("orca-canary-rx".into())
                .spawn(move || {
                    run_linux_canary_reader(inotify, wfd, epoch, r_stop, r_delivery, r_seq, r_wake);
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

        let p_live = live_subscriptions.clone();
        let p_delivery = last_delivery_ms.clone();
        let p_seq = canary_delivery_seq.clone();
        let p_stop = stop.clone();
        let p_wake = wake.clone();
        let probe_handle = thread::Builder::new()
            .name("orca-canary".into())
            .spawn(move || {
                run_canary_loop(
                    canary_dir,
                    epoch,
                    p_live,
                    p_delivery,
                    p_seq,
                    p_stop,
                    p_wake,
                    emitter,
                );
            })
            .ok();

        Some(Self {
            live_subscriptions,
            last_delivery_ms,
            epoch,
            stop,
            wake,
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
        let prev = self.live_subscriptions.fetch_add(1, Ordering::AcqRel);
        if prev == 0 {
            let (lock, cv) = &*self.wake;
            if let Ok(_g) = lock.lock() {
                cv.notify_all();
            }
        }
    }

    pub fn note_subscription_removed(&self) {
        let mut cur = self.live_subscriptions.load(Ordering::Acquire);
        while cur > 0 {
            match self.live_subscriptions.compare_exchange_weak(
                cur,
                cur - 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => break,
                Err(next) => cur = next,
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
            let (lock, cv) = &*self.wake;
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
    wake: Arc<(Mutex<()>, Condvar)>,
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
        if ready < 0 || stop.load(Ordering::Acquire) || (pfds[1].revents & libc::POLLIN) != 0 {
            break;
        }
        if (pfds[0].revents & libc::POLLIN) != 0 && inotify.read_events(&mut buf).is_ok() {
            last_delivery_ms.store(elapsed_ms(epoch), Ordering::Release);
            canary_delivery_seq.fetch_add(1, Ordering::AcqRel);
            let (lock, cv) = &*wake;
            if let Ok(_g) = lock.lock() {
                cv.notify_all();
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_canary_loop(
    canary_dir: PathBuf,
    epoch: Instant,
    live_subscriptions: Arc<AtomicUsize>,
    last_delivery_ms: Arc<AtomicU64>,
    canary_delivery_seq: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
    wake: Arc<(Mutex<()>, Condvar)>,
    emitter: NdjsonEmitter,
) {
    let probe_path = canary_dir.join("orca-sidecar-canary.probe");
    let mut seq: u64 = 0;
    let mut misses: u32 = 0;
    let mut health: Option<&'static str> = None;
    let (lock, cv) = &*wake;

    while !stop.load(Ordering::Acquire) {
        if live_subscriptions.load(Ordering::Acquire) == 0 {
            let Ok(guard) = lock.lock() else {
                return;
            };
            if !stop.load(Ordering::Acquire) && live_subscriptions.load(Ordering::Acquire) == 0 {
                let _ = cv.wait_timeout(guard, PROBE_INTERVAL);
            }
            continue;
        }

        let now_ms = elapsed_ms(epoch);
        let last_ms = last_delivery_ms.load(Ordering::Acquire);
        // If real native events recently proved delivery and we are already healthy, skip disk write.
        if health == Some("healthy")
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
            if let Ok(guard) = lock.lock() {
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
            if stop.load(Ordering::Acquire) {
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

        if delivered {
            misses = 0;
            if health != Some("healthy") {
                health = Some("healthy");
                emitter.emit(&WatcherToHostMessage::DeliveryHealth { state: "healthy" });
            }
        } else {
            misses = misses.saturating_add(1);
            if misses >= MAX_CONSECUTIVE_MISSES && health != Some("stalled") {
                health = Some("stalled");
                emitter.emit(&WatcherToHostMessage::DeliveryHealth { state: "stalled" });
            }
        }

        if let Ok(guard) = lock.lock() {
            if !stop.load(Ordering::Acquire) {
                let _ = cv.wait_timeout(guard, PROBE_INTERVAL);
            }
        }
    }
    let _ = std::fs::remove_file(&probe_path);
}
