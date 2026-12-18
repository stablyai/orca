//! `file` mode: one OS watch on one regular file, never a recursive or parent-folder subscription
//! (Windows has no per-file API, so it reads the parent folder non-recursively and filters by name).

use crate::protocol::{NdjsonEmitter, WatcherEvent, WatcherToHostMessage};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const SETTLE: Duration = Duration::from_millis(75);
const REMOVED_SETTLE: Duration = Duration::from_millis(100);
const MAX_SETTLE: Duration = Duration::from_millis(1_600);
const ARM_ATTEMPTS: usize = 3;
const ROOT_DELETED: &str = "File watcher root was deleted";

/// Identity is (dev, ino); Windows watches the folder, so a removed record stands in for it.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Snapshot {
    identity: (u64, u64),
    stamp: (u64, i64, i64),
}

enum Wake {
    Stop,
    /// A timeout, or OS activity that does not concern the file.
    Idle,
    /// The file may have changed; `true` when it was removed or renamed away.
    Change(bool),
    Failed(String),
}

#[cfg(unix)]
fn snapshot(meta: &std::fs::Metadata) -> Snapshot {
    use std::os::unix::fs::MetadataExt;
    let ns = |s: i64, n: i64| s.saturating_mul(1_000_000_000).saturating_add(n);
    let identity = (meta.dev(), meta.ino());
    let stamp = (
        meta.len(),
        ns(meta.mtime(), meta.mtime_nsec()),
        ns(meta.ctime(), meta.ctime_nsec()),
    );
    Snapshot { identity, stamp }
}

#[cfg(windows)]
fn snapshot(meta: &std::fs::Metadata) -> Snapshot {
    use std::os::windows::fs::MetadataExt;
    let stamp = (
        meta.file_size(),
        meta.creation_time() as i64,
        meta.last_write_time() as i64,
    );
    Snapshot {
        identity: (0, 0),
        stamp,
    }
}

fn is_missing(err: &io::Error) -> bool {
    matches!(
        err.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
    )
}

/// `Ok(None)` when the path is gone or no longer a regular file.
fn stat_file(path: &Path) -> io::Result<Option<Snapshot>> {
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_file() => Ok(Some(snapshot(&meta))),
        Ok(_) => Ok(None),
        Err(err) if is_missing(&err) => Ok(None),
        Err(err) => Err(err),
    }
}

fn wait_ms(timeout: Option<Duration>) -> Option<u64> {
    timeout.map(|t| t.as_nanos().div_ceil(1_000_000).min(i32::MAX as u128) as u64)
}

/// Arms the OS watch first, then proves the path still names the object it armed.
fn arm(watcher: &mut os::Watcher, path: &Path) -> io::Result<Option<Snapshot>> {
    for _ in 0..ARM_ATTEMPTS {
        let (Some(before), true) = (stat_file(path)?, watcher.arm(path)?) else {
            return Ok(None);
        };
        match stat_file(path)? {
            Some(after) if after.identity == before.identity => return Ok(Some(after)),
            Some(_) => {}
            None => return Ok(None),
        }
    }
    Err(io::Error::other("file kept being replaced while arming"))
}

#[derive(Debug, PartialEq, Eq)]
enum Report {
    Update,
    Deleted,
    Failed(String),
}

/// Returns from the OS wait and settle windows closed, for the operation-count tests.
#[derive(Default)]
struct Counts {
    waits: AtomicU64,
    settles: AtomicU64,
}

pub(crate) struct FileWatch {
    waker: os::Waker,
    thread: Option<JoinHandle<()>>,
    #[cfg(test)]
    counts: Arc<Counts>,
}

impl FileWatch {
    pub fn stop(mut self) -> bool {
        self.waker.wake();
        self.thread.take().is_none_or(|t| t.join().is_ok())
    }
}

pub(crate) fn start_file_watch(
    id: u64,
    gen_id: u64,
    path: PathBuf,
    emitter: NdjsonEmitter,
) -> Result<FileWatch, String> {
    let logical = path.to_string_lossy().into_owned();
    let event = move |kind| WatcherToHostMessage::Events {
        id,
        events: vec![WatcherEvent {
            kind,
            path: logical.clone(),
            is_directory: None,
        }],
    };
    spawn_watch(path, move |report| {
        let (kind, message) = match report {
            Report::Update => (Some("update"), None),
            Report::Deleted => (Some("delete"), Some(ROOT_DELETED.to_string())),
            Report::Failed(message) => (None, Some(message)),
        };
        if let Some(kind) = kind {
            emitter.emit_for_gen(gen_id, &event(kind));
        }
        if let Some(message) = message {
            emitter.emit_for_gen(gen_id, &WatcherToHostMessage::WatchError { id, message });
        }
    })
}

fn spawn_watch(
    path: PathBuf,
    report: impl FnMut(Report) + Send + 'static,
) -> Result<FileWatch, String> {
    let counts = Arc::new(Counts::default());
    let thread_counts = counts.clone();
    let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel(1);
    // Arm on the watch thread: Windows cancels a pending folder read when its issuing thread exits.
    let thread = thread::Builder::new()
        .name("orca-file-watch".into())
        .spawn(move || {
            let armed = os::Watcher::new().and_then(|(mut watcher, waker)| {
                Ok(arm(&mut watcher, &path)?.map(|last| (watcher, waker, last)))
            });
            let failure = match armed {
                Ok(Some((watcher, waker, last))) => {
                    if ready_tx.send(Ok(waker)).is_ok() {
                        run_watch(watcher, &path, last, &thread_counts, report);
                    }
                    return;
                }
                Ok(None) => format!("Watch file does not exist: {}", path.display()),
                Err(err) => format!("Failed to watch {}: {err}", path.display()),
            };
            let _ = ready_tx.send(Err(failure));
        })
        .map_err(|e| e.to_string())?;
    let failure = match ready_rx.recv() {
        Ok(Ok(waker)) => {
            return Ok(FileWatch {
                waker,
                thread: Some(thread),
                #[cfg(test)]
                counts,
            })
        }
        Ok(Err(failure)) => failure,
        Err(_) => "File watch thread exited".to_string(),
    };
    let _ = thread.join();
    Err(failure)
}

/// Blocks with no timeout. The first wake opens a fixed window, so a file written non-stop
/// still reports; the window doubles while wakes return before it would elapse again.
fn run_watch(
    mut watcher: os::Watcher,
    path: &Path,
    mut last: Snapshot,
    counts: &Counts,
    mut report: impl FnMut(Report),
) {
    let mut window = SETTLE;
    let mut last_settle: Option<Instant> = None;
    loop {
        let wake = watcher.wait(None);
        counts.waits.fetch_add(1, Ordering::Relaxed);
        let mut removed = match wake {
            Wake::Stop => return,
            Wake::Idle => continue,
            Wake::Change(removed) => removed,
            Wake::Failed(message) => return report(Report::Failed(message)),
        };
        let busy = last_settle.is_some_and(|t| t.elapsed() < window);
        window = (if busy { window * 2 } else { SETTLE }).min(MAX_SETTLE);
        // Deaf to the file during the window: further writes cost this thread nothing, and the
        // stat after `resume` still sees them.
        watcher.pause();
        let mut rest = if removed {
            window.max(REMOVED_SETTLE)
        } else {
            window
        };
        let mut lost = false;
        let next = loop {
            let deadline = Instant::now() + rest;
            while let Some(remaining) = deadline.checked_duration_since(Instant::now()) {
                let wake = watcher.wait(Some(remaining));
                counts.waits.fetch_add(1, Ordering::Relaxed);
                match wake {
                    Wake::Stop => return,
                    Wake::Failed(message) => return report(Report::Failed(message)),
                    Wake::Idle | Wake::Change(_) => {}
                }
            }
            counts.settles.fetch_add(1, Ordering::Relaxed);
            lost |= watcher.resume();
            match stat_file(path) {
                Ok(Some(next)) => break Some(next),
                // Removal first seen here: give a delete-then-create save its full delay.
                Ok(None) if !removed => {
                    (removed, rest) = (true, REMOVED_SETTLE);
                    watcher.pause();
                }
                Ok(None) => return report(Report::Deleted),
                Err(_) if !lost => break None,
                Err(err) => return report(Report::Failed(format!("File watch failed: {err}"))),
            }
        };
        last_settle = Some(Instant::now());
        let Some(next) = next else { continue };
        let settled = if lost || next.identity != last.identity {
            match arm(&mut watcher, path) {
                Ok(Some(armed)) => armed,
                Ok(None) => return report(Report::Deleted),
                Err(err) => return report(Report::Failed(format!("File watch failed: {err}"))),
            }
        } else {
            next
        };
        // Windows has no identity, so a removed record alone proves a replacement.
        if removed || settled != last {
            report(Report::Update);
        }
        last = settled;
    }
}

#[cfg(target_os = "linux")]
mod os {
    use super::{is_missing, wait_ms, Wake};
    use inotify::{EventMask, Inotify, WatchDescriptor, WatchMask};
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::path::Path;
    use std::sync::Arc;
    use std::time::Duration;

    const MASK: WatchMask = WatchMask::MODIFY
        .union(WatchMask::CLOSE_WRITE)
        .union(WatchMask::ATTRIB)
        .union(WatchMask::DELETE_SELF)
        .union(WatchMask::MOVE_SELF);

    pub struct Waker(Arc<OwnedFd>);

    impl Waker {
        pub fn wake(&self) {
            let val: u64 = 1;
            // SAFETY: writes one u64 to an open non-blocking eventfd.
            unsafe { libc::write(self.0.as_raw_fd(), (&val as *const u64).cast(), 8) };
        }
    }

    pub struct Watcher {
        inotify: Inotify,
        wd: Option<WatchDescriptor>,
        paused: bool,
        wake: Arc<OwnedFd>,
        buffer: Vec<u8>,
    }

    impl Watcher {
        pub fn new() -> io::Result<(Self, Waker)> {
            let inotify = Inotify::init()?;
            // SAFETY: creates a non-blocking close-on-exec eventfd for teardown wakeup.
            let raw = unsafe { libc::eventfd(0, libc::EFD_NONBLOCK | libc::EFD_CLOEXEC) };
            if raw < 0 {
                return Err(io::Error::last_os_error());
            }
            // SAFETY: raw is a fresh descriptor nothing else owns.
            let wake = Arc::new(unsafe { OwnedFd::from_raw_fd(raw) });
            let buffer = vec![0u8; 4096];
            Ok((
                Self {
                    inotify,
                    wd: None,
                    paused: false,
                    wake: wake.clone(),
                    buffer,
                },
                Waker(wake),
            ))
        }

        /// Keeps the watch (re-adding it can fail on permissions or the watch limit) and only
        /// stops polling it.
        pub fn pause(&mut self) {
            self.paused = true;
        }

        /// Discards what queued while paused; `true` when the watch no longer follows the path.
        pub fn resume(&mut self) -> bool {
            self.paused = false;
            !matches!(self.drain(), Wake::Idle | Wake::Change(false))
        }

        /// Watches the file itself, so sibling writes never reach this thread.
        pub fn arm(&mut self, path: &Path) -> io::Result<bool> {
            if let Some(old) = self.wd.take() {
                let _ = self.inotify.watches().remove(old);
            }
            match self.inotify.watches().add(path, MASK) {
                Ok(wd) => self.wd = Some(wd),
                Err(err) if is_missing(&err) => return Ok(false),
                Err(err) => return Err(err),
            }
            Ok(true)
        }

        pub fn wait(&mut self, timeout: Option<Duration>) -> Wake {
            let ms = wait_ms(timeout).map_or(-1, |ms| ms as i32);
            let pollfd = |fd| libc::pollfd {
                fd,
                events: libc::POLLIN,
                revents: 0,
            };
            let mut fds = [
                pollfd(self.wake.as_raw_fd()),
                pollfd(self.inotify.as_raw_fd()),
            ];
            let count = if self.paused { 1 } else { 2 };
            // SAFETY: fds is a valid 2-element array of descriptors owned by this watcher.
            let ready = unsafe { libc::poll(fds.as_mut_ptr(), count, ms) };
            if ready < 0 {
                let err = io::Error::last_os_error();
                if err.kind() == io::ErrorKind::Interrupted {
                    return Wake::Idle;
                }
                return Wake::Failed(format!("inotify poll failed: {err}"));
            }
            if fds[0].revents != 0 {
                return Wake::Stop;
            }
            if self.paused {
                return Wake::Idle;
            }
            self.drain()
        }

        /// Reads every queued event, so a burst costs one return.
        fn drain(&mut self) -> Wake {
            let gone = EventMask::DELETE_SELF | EventMask::MOVE_SELF | EventMask::IGNORED;
            let mut wake = Wake::Idle;
            loop {
                let events = match self.inotify.read_events(&mut self.buffer) {
                    Ok(events) => events,
                    Err(err) if err.kind() == io::ErrorKind::WouldBlock => return wake,
                    Err(err) => return Wake::Failed(format!("inotify read failed: {err}")),
                };
                for ev in events {
                    let mine = self.wd.as_ref() == Some(&ev.wd);
                    if mine || ev.mask.contains(EventMask::Q_OVERFLOW) {
                        let was = matches!(wake, Wake::Change(true));
                        wake = Wake::Change(was || (mine && ev.mask.intersects(gone)));
                    }
                }
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod os {
    use super::{is_missing, wait_ms, Wake};
    use crate::macos_shallow_kqueue::{open_evtonly, register_vnode, OwnedFd, FILE_NOTES};
    use std::io;
    use std::path::Path;
    use std::sync::Arc;
    use std::time::Duration;

    const GONE: u32 = libc::NOTE_DELETE | libc::NOTE_RENAME | libc::NOTE_REVOKE;

    fn kevent(kq: i32, ident: usize, filter: i16, flags: u16, fflags: u32) -> io::Result<()> {
        let kev = libc::kevent {
            ident,
            filter,
            flags,
            fflags,
            data: 0,
            udata: std::ptr::null_mut(),
        };
        // SAFETY: valid kqueue descriptor and a single kevent struct.
        if unsafe { libc::kevent(kq, &kev, 1, std::ptr::null_mut(), 0, std::ptr::null()) } < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Triggers the kqueue's user event, so teardown needs no pipe.
    pub struct Waker(Arc<OwnedFd>);

    impl Waker {
        pub fn wake(&self) {
            let _ = kevent(self.0 .0, 0, libc::EVFILT_USER, 0, libc::NOTE_TRIGGER);
        }
    }

    pub struct Watcher {
        kq: Arc<OwnedFd>,
        file: Option<OwnedFd>,
    }

    impl Watcher {
        pub fn new() -> io::Result<(Self, Waker)> {
            // SAFETY: kqueue() creates a new descriptor; kqueues are not inherited by children.
            let raw = unsafe { libc::kqueue() };
            if raw < 0 {
                return Err(io::Error::last_os_error());
            }
            let kq = Arc::new(OwnedFd(raw));
            kevent(kq.0, 0, libc::EVFILT_USER, libc::EV_ADD | libc::EV_CLEAR, 0)?;
            Ok((
                Self {
                    kq: kq.clone(),
                    file: None,
                },
                Waker(kq),
            ))
        }

        /// Keeps the descriptor; `state` turns its kqueue event off (EV_DISABLE) or back on.
        fn set_events(&self, state: u16) -> bool {
            let flags = libc::EV_ADD | libc::EV_CLEAR | state;
            self.file.as_ref().is_some_and(|fd| {
                kevent(
                    self.kq.0,
                    fd.0 as usize,
                    libc::EVFILT_VNODE,
                    flags,
                    FILE_NOTES,
                )
                .is_ok()
            })
        }

        pub fn pause(&mut self) {
            self.set_events(libc::EV_DISABLE);
        }

        /// `true` when the watch no longer follows the path.
        pub fn resume(&mut self) -> bool {
            !self.set_events(libc::EV_ENABLE)
        }

        /// A vnode watch on the file's own descriptor: no parent folder, no timer.
        pub fn arm(&mut self, path: &Path) -> io::Result<bool> {
            self.file = None;
            let fd = match open_evtonly(path, false, true) {
                Ok(fd) => fd,
                Err(err) if is_missing(&err) => return Ok(false),
                Err(err) => return Err(err),
            };
            register_vnode(self.kq.0, fd.0, FILE_NOTES)?;
            self.file = Some(fd);
            Ok(true)
        }

        pub fn wait(&mut self, timeout: Option<Duration>) -> Wake {
            let ts = wait_ms(timeout).map(|ms| libc::timespec {
                tv_sec: (ms / 1_000) as libc::time_t,
                tv_nsec: ((ms % 1_000) * 1_000_000) as libc::c_long,
            });
            let ts_ptr = ts.as_ref().map_or(std::ptr::null(), |t| t as *const _);
            // SAFETY: kevent is plain data; an all-zero value is valid.
            let mut events: [libc::kevent; 4] = unsafe { std::mem::zeroed() };
            // SAFETY: valid kqueue descriptor, stack event buffer, optional valid timespec.
            let n = unsafe {
                libc::kevent(
                    self.kq.0,
                    std::ptr::null(),
                    0,
                    events.as_mut_ptr(),
                    4,
                    ts_ptr,
                )
            };
            if n < 0 {
                let err = io::Error::last_os_error();
                if err.kind() == io::ErrorKind::Interrupted {
                    return Wake::Idle;
                }
                return Wake::Failed(format!("kqueue wait failed: {err}"));
            }
            let file = self.file.as_ref().map(|fd| fd.0 as usize);
            let mut wake = Wake::Idle;
            for ev in &events[..n as usize] {
                if ev.filter == libc::EVFILT_USER {
                    return Wake::Stop;
                }
                if Some(ev.ident) == file {
                    let was = matches!(wake, Wake::Change(true));
                    wake = Wake::Change(was || ev.fflags & GONE != 0);
                }
            }
            wake
        }
    }
}

#[cfg(target_os = "windows")]
mod os {
    use super::{is_missing, wait_ms, Wake};
    use crate::windows_watcher::{
        open_dir_handle, CancelIoEx, CreateEventW, GetLastError, GetOverlappedResult, HandleGuard,
        Overlapped, ReadDirectoryChangesW, ResetEvent, SetEvent, WaitForMultipleObjects,
        DIR_BUFFER_BYTES, ERROR_IO_PENDING, ERROR_NOTIFY_ENUM_DIR, FILE_ACTION_REMOVED,
        FILE_ACTION_RENAMED_OLD_NAME, FILE_LIST_DIRECTORY, FILE_NOTIFY_FILTER, WAIT_OBJECT_0,
        WAIT_TIMEOUT,
    };
    use std::io;
    use std::path::Path;
    use std::sync::Arc;
    use std::time::Duration;

    pub struct Waker(Arc<HandleGuard>);

    impl Waker {
        pub fn wake(&self) {
            // SAFETY: the stop event stays open while either side holds the Arc.
            unsafe { SetEvent(self.0 .0) };
        }
    }

    pub struct Watcher {
        stop_event: Arc<HandleGuard>,
        io_event: HandleGuard,
        parent: Option<HandleGuard>,
        pending: bool,
        failed_reads: u8,
        overlapped: Box<Overlapped>,
        buffer: Vec<u8>,
        name: String,
    }

    // SAFETY: the raw pointers are owned kernel HANDLEs or point into this struct's own heap
    // allocations, which only the owning thread touches.
    unsafe impl Send for Watcher {}

    fn new_event() -> io::Result<HandleGuard> {
        // SAFETY: creates an unnamed manual-reset event.
        let raw = unsafe { CreateEventW(std::ptr::null_mut(), 1, 0, std::ptr::null()) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok(HandleGuard(raw))
    }

    fn overlapped(h_event: *mut std::ffi::c_void) -> Overlapped {
        let (internal, internal_high, offset, offset_high) = (0, 0, 0, 0);
        Overlapped {
            internal,
            internal_high,
            offset,
            offset_high,
            h_event,
        }
    }

    impl Watcher {
        pub fn new() -> io::Result<(Self, Waker)> {
            let stop_event = Arc::new(new_event()?);
            let watcher = Self {
                stop_event: stop_event.clone(),
                io_event: new_event()?,
                parent: None,
                pending: false,
                failed_reads: 0,
                overlapped: Box::new(overlapped(std::ptr::null_mut())),
                buffer: vec![0u8; DIR_BUFFER_BYTES],
                name: String::new(),
            };
            Ok((watcher, Waker(stop_event)))
        }

        pub fn pause(&mut self) {
            self.disarm();
        }

        /// The folder handle is closed for the window, so every settle re-arms.
        pub fn resume(&mut self) -> bool {
            true
        }

        /// Closes the parent handle at once so a build can delete and recreate the folder.
        fn disarm(&mut self) {
            if let Some(parent) = self.parent.take() {
                if std::mem::take(&mut self.pending) {
                    let mut ignored = 0u32;
                    // SAFETY: cancel and wait out the read so the kernel stops writing our buffer.
                    unsafe {
                        CancelIoEx(parent.0, &mut *self.overlapped);
                        GetOverlappedResult(parent.0, &mut *self.overlapped, &mut ignored, 1);
                    }
                }
            }
        }

        fn start_read(&mut self) -> io::Result<()> {
            let Some(parent) = &self.parent else {
                return Ok(());
            };
            *self.overlapped = overlapped(self.io_event.0);
            // SAFETY: the event, buffer and boxed OVERLAPPED outlive the read; disarm waits it out.
            let ok = unsafe {
                ResetEvent(self.io_event.0);
                ReadDirectoryChangesW(
                    parent.0,
                    self.buffer.as_mut_ptr().cast(),
                    self.buffer.len() as u32,
                    0,
                    FILE_NOTIFY_FILTER,
                    std::ptr::null_mut(),
                    &mut *self.overlapped,
                    std::ptr::null_mut(),
                )
            };
            // SAFETY: GetLastError has no preconditions.
            if ok == 0 && unsafe { GetLastError() } != ERROR_IO_PENDING {
                return Err(io::Error::last_os_error());
            }
            self.pending = true;
            Ok(())
        }

        /// The read is issued before the caller's verifying stat, so no later write is missed.
        pub fn arm(&mut self, path: &Path) -> io::Result<bool> {
            self.disarm();
            let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
                return Err(io::Error::from(io::ErrorKind::InvalidInput));
            };
            self.name = name.to_string_lossy().to_uppercase();
            let native = match std::fs::canonicalize(parent) {
                Ok(native) => native,
                Err(err) if is_missing(&err) => return Ok(false),
                Err(err) => return Err(err),
            };
            let handle = open_dir_handle(&native, FILE_LIST_DIRECTORY, true)
                .map_err(|code| io::Error::from_raw_os_error(code as i32))?;
            self.parent = Some(HandleGuard(handle));
            if let Err(err) = self.start_read() {
                self.disarm();
                return Err(err);
            }
            Ok(true)
        }

        /// `Some(removed)` if a record could be the file: its name in any case, or an 8.3 short name.
        fn scan(&self, len: usize) -> Option<bool> {
            let buf = &self.buffer[..len.min(self.buffer.len())];
            let word =
                |at: usize| u32::from_le_bytes([buf[at], buf[at + 1], buf[at + 2], buf[at + 3]]);
            let (mut offset, mut found) = (0usize, None);
            while offset + 12 <= buf.len() {
                let (next, action) = (word(offset) as usize, word(offset + 4));
                let end = (offset + 12)
                    .saturating_add(word(offset + 8) as usize)
                    .min(buf.len());
                let (pairs, _) = buf[offset + 12..end].as_chunks::<2>();
                let units = pairs.iter().map(|b| u16::from_le_bytes(*b));
                let upper = char::decode_utf16(units.clone())
                    .flat_map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER).to_uppercase());
                if upper.eq(self.name.chars()) {
                    let gone = matches!(action, FILE_ACTION_REMOVED | FILE_ACTION_RENAMED_OLD_NAME);
                    found = Some(found.unwrap_or(false) || gone);
                } else if units.clone().any(|unit| unit == u16::from(b'~')) {
                    found = Some(found.unwrap_or(false));
                }
                if next == 0 {
                    break;
                }
                offset = offset.saturating_add(next);
            }
            found
        }

        pub fn wait(&mut self, timeout: Option<Duration>) -> Wake {
            let ms = wait_ms(timeout).map_or(u32::MAX, |ms| ms as u32);
            let handles = [self.stop_event.0, self.io_event.0];
            let count = if self.parent.is_some() { 2 } else { 1 };
            // SAFETY: both HANDLEs are live events.
            let rc = unsafe { WaitForMultipleObjects(count, handles.as_ptr(), 0, ms) };
            if rc == WAIT_OBJECT_0 {
                return Wake::Stop;
            }
            if rc == WAIT_TIMEOUT {
                return Wake::Idle;
            }
            let Some(parent) = self.parent.as_ref().filter(|_| rc == WAIT_OBJECT_0 + 1) else {
                return Wake::Failed(format!("wait failed: {}", io::Error::last_os_error()));
            };
            let mut transferred = 0u32;
            // SAFETY: the io event is signaled, so the read has completed.
            let ok = unsafe {
                GetOverlappedResult(parent.0, &mut *self.overlapped, &mut transferred, 0)
            };
            self.pending = false;
            // SAFETY: GetLastError has no preconditions.
            if ok == 0 && unsafe { GetLastError() } != ERROR_NOTIFY_ENUM_DIR {
                // Delete-pending folders answer ERROR_ACCESS_DENIED; release them now.
                self.disarm();
                self.failed_reads += 1;
                if self.failed_reads >= 3 {
                    return Wake::Failed("folder read keeps failing".into());
                }
                return Wake::Change(true);
            }
            self.failed_reads = 0;
            // Zero bytes means the record buffer overflowed.
            let found = if ok == 0 || transferred == 0 {
                Some(false)
            } else {
                self.scan(transferred as usize)
            };
            if let Some(gone) = found {
                return Wake::Change(gone);
            }
            if self.start_read().is_err() {
                self.disarm();
                return Wake::Change(true);
            }
            Wake::Idle
        }
    }

    impl Drop for Watcher {
        fn drop(&mut self) {
            self.disarm();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("orca-file-watch-{label}-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn waits_stay_flat_as_sibling_and_watched_file_writes_grow_tenfold() {
        use std::io::Write;
        let root = temp_dir("siblings");
        let dist = root.join("dist");
        std::fs::create_dir_all(&dist).unwrap();
        let file = dist.join("watched.txt");
        std::fs::write(&file, "v1").unwrap();
        let (tx, rx) = mpsc::channel();
        let watch = spawn_watch(file.clone(), move |r| {
            let _ = tx.send(r);
        })
        .unwrap();
        let counts = || {
            (
                watch.counts.waits.load(Ordering::Relaxed),
                watch.counts.settles.load(Ordering::Relaxed),
            )
        };

        thread::sleep(Duration::from_millis(300));
        assert_eq!(counts(), (0, 0), "idle");

        for n in [1_000, 10_000] {
            for i in 0..n {
                std::fs::write(dist.join(format!("sibling-{n}-{i}.js")), "x").unwrap();
            }
            thread::sleep(Duration::from_millis(400));
            assert!(rx.try_recv().is_err(), "sibling writes must not report");
            let (waits, settles) = counts();
            // Windows reads the folder; only an overflowed 64 KiB buffer may open a window.
            if cfg!(windows) {
                assert!(settles <= n / 250, "{n} siblings: {settles} settles");
            } else {
                assert_eq!((waits, settles), (0, 0), "{n} siblings");
            }
        }

        for n in [1_000, 10_000] {
            let (waits, settles) = counts();
            let mut appender = std::fs::OpenOptions::new()
                .append(true)
                .open(&file)
                .unwrap();
            for i in 0..n {
                appender.write_all(b"x").unwrap();
                // Spread the burst over the window so each batch could wake the thread.
                if i % 100 == 99 {
                    thread::sleep(Duration::from_millis(1));
                }
            }
            drop(appender);
            assert_eq!(rx.recv_timeout(Duration::from_secs(5)), Ok(Report::Update));
            while rx.recv_timeout(Duration::from_secs(2)).is_ok() {}
            let (waits, settles) = (counts().0 - waits, counts().1 - settles);
            assert!(
                settles >= 1 && waits <= 4 * settles,
                "{n} writes: {waits} waits"
            );
        }
        assert!(watch.stop());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn unreadable_file_keeps_its_watch() {
        use std::os::unix::fs::PermissionsExt;
        let root = temp_dir("unreadable");
        let file = root.join("watched.txt");
        std::fs::write(&file, "v1").unwrap();
        let (tx, rx) = mpsc::channel();
        let watch = spawn_watch(file.clone(), move |r| {
            let _ = tx.send(r);
        })
        .unwrap();
        for mode in [0o000, 0o644] {
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(mode)).unwrap();
            assert_eq!(rx.recv_timeout(Duration::from_secs(5)), Ok(Report::Update));
        }
        std::fs::write(&file, "v2").unwrap();
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)), Ok(Report::Update));
        assert!(watch.stop());
        let _ = std::fs::remove_dir_all(&root);
    }
}
