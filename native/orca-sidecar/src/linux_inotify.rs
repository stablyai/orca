use crate::filter::WatchFilter;
use crate::protocol::WatcherEvent;
use crate::watcher::BatchItem;
use inotify::{EventMask, Inotify, WatchDescriptor, WatchMask, Watches};
use std::collections::{HashMap, HashSet};
use std::ffi::{CString, OsString};
use std::io;
use std::os::fd::{AsRawFd, RawFd};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const BASE_MASK: WatchMask = WatchMask::CREATE
    .union(WatchMask::DELETE)
    .union(WatchMask::MODIFY)
    .union(WatchMask::CLOSE_WRITE)
    .union(WatchMask::ATTRIB)
    .union(WatchMask::MOVED_FROM)
    .union(WatchMask::MOVED_TO)
    .union(WatchMask::ONLYDIR)
    .union(WatchMask::EXCL_UNLINK)
    .union(WatchMask::DONT_FOLLOW);

const ROOT_MASK: WatchMask = BASE_MASK
    .union(WatchMask::DELETE_SELF)
    .union(WatchMask::MOVE_SELF);

const MAX_DEFERRED_CRAWL_DIRS: usize = 256;
const PENDING_MOVE_GRACE: Duration = Duration::from_millis(150);

#[derive(Default)]
struct DeferredWatchRecovery {
    full_rescan: bool,
    dirs: Vec<PathBuf>,
}

impl DeferredWatchRecovery {
    fn defer_dir(&mut self, dir: PathBuf) {
        if self.full_rescan {
            return;
        }
        if self.dirs.iter().any(|existing| existing == &dir) {
            return;
        }
        if self.dirs.len() >= MAX_DEFERRED_CRAWL_DIRS {
            self.dirs.clear();
            self.full_rescan = true;
        } else {
            self.dirs.push(dir);
        }
    }

    fn request_full_rescan(&mut self) {
        self.full_rescan = true;
        self.dirs.clear();
    }

    fn take(&mut self) -> (bool, Vec<PathBuf>) {
        let full = self.full_rescan;
        self.full_rescan = false;
        let dirs = std::mem::take(&mut self.dirs);
        (full, dirs)
    }
}

pub struct CrawlOutcome {
    pub overflowed: bool,
}

pub struct LinuxInotifyState {
    watches: Mutex<Watches>,
    wd_to_path: Mutex<HashMap<WatchDescriptor, PathBuf>>,
    root_wd: Mutex<Option<WatchDescriptor>>,
    deferred_recovery: Mutex<DeferredWatchRecovery>,
    recovery_lock: Mutex<()>,
    wake_fd: RawFd,
}

impl Drop for LinuxInotifyState {
    fn drop(&mut self) {
        if self.wake_fd >= 0 {
            // SAFETY: wake_fd is an owned eventfd created in start_linux_inotify.
            unsafe {
                libc::close(self.wake_fd);
            }
        }
    }
}

/// Opens and enumerates a directory with `O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC` so a concurrent
/// symlink replacement at `dir` can never escape the watched tree during recursive walks.
fn read_dir_nofollow(dir: &Path, follow_root: bool) -> io::Result<Vec<(OsString, Option<bool>, bool)>> {
    let c_path = CString::new(dir.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "path contains NUL"))?;
    let mut flags = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC;
    if !follow_root {
        flags |= libc::O_NOFOLLOW;
    }
    // SAFETY: c_path is a valid NUL-terminated path string.
    let fd = unsafe { libc::open(c_path.as_ptr(), flags) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: fd is a valid open directory descriptor; fdopendir takes ownership on success.
    let dirp = unsafe { libc::fdopendir(fd) };
    if dirp.is_null() {
        let err = io::Error::last_os_error();
        // SAFETY: fdopendir failed so fd is still owned by us.
        unsafe {
            libc::close(fd);
        }
        return Err(err);
    }
    let mut entries = Vec::new();
    loop {
        // SAFETY: clearing thread-local errno before readdir distinguishes EOF from I/O errors (e.g. EIO).
        unsafe {
            *libc::__errno_location() = 0;
        }
        // SAFETY: dirp is an open DIR* owned by this function.
        let ent = unsafe { libc::readdir(dirp) };
        if ent.is_null() {
            let err = io::Error::last_os_error();
            if err.raw_os_error().unwrap_or(0) != 0 {
                // SAFETY: dirp is valid and closed exactly once here (which also closes fd).
                unsafe {
                    libc::closedir(dirp);
                }
                return Err(err);
            }
            break;
        }
        // SAFETY: ent is a valid dirent pointer returned by readdir.
        let (name_bytes, d_type) = unsafe {
            let name_ptr = (*ent).d_name.as_ptr();
            let cstr = std::ffi::CStr::from_ptr(name_ptr);
            (cstr.to_bytes().to_vec(), (*ent).d_type)
        };
        if name_bytes == b"." || name_bytes == b".." {
            continue;
        }
        let name = OsString::from_vec(name_bytes);
        let (is_dir, is_symlink) = match d_type {
            libc::DT_DIR => (Some(true), false),
            libc::DT_LNK => (Some(false), true),
            libc::DT_REG | libc::DT_FIFO | libc::DT_SOCK | libc::DT_BLK | libc::DT_CHR => {
                (Some(false), false)
            }
            _ => (None, false),
        };
        entries.push((name, is_dir, is_symlink));
    }
    // SAFETY: dirp is valid and closed exactly once here (which also closes fd).
    unsafe {
        libc::closedir(dirp);
    }
    Ok(entries)
}

fn is_vanished_io_err(err: &io::Error) -> bool {
    matches!(
        err.raw_os_error(),
        Some(libc::ENOENT) | Some(libc::ENOTDIR) | Some(libc::ELOOP)
    )
}

impl LinuxInotifyState {
    pub fn wake(&self) {
        if self.wake_fd >= 0 {
            let val: u64 = 1;
            // SAFETY: writing an 8-byte u64 to a non-blocking eventfd wakes poll immediately.
            unsafe {
                libc::write(
                    self.wake_fd,
                    (&val as *const u64).cast::<libc::c_void>(),
                    std::mem::size_of::<u64>(),
                );
            }
        }
    }

    pub fn defer_crawl_dir(&self, dir: PathBuf) {
        if let Ok(mut recovery) = self.deferred_recovery.lock() {
            recovery.defer_dir(dir);
        }
    }

    pub fn request_full_rescan(&self) {
        if let Ok(mut recovery) = self.deferred_recovery.lock() {
            recovery.request_full_rescan();
        }
    }

    /// Recovers any deferred watch registrations. Returns `Ok(true)` if any watches were
    /// rebuilt/added so callers can emit a post-recovery `Overflow` for events in the race window.
    pub fn recover_deferred_watches(
        &self,
        filter: &WatchFilter,
        stop: &AtomicBool,
    ) -> Result<bool, String> {
        let Ok(_guard) = self.recovery_lock.lock() else {
            return Ok(false);
        };
        if stop.load(Ordering::Acquire) {
            return Ok(false);
        }
        let (full_rescan, dirs) = match self.deferred_recovery.lock() {
            Ok(mut recovery) => recovery.take(),
            Err(_) => return Ok(false),
        };
        if !full_rescan && dirs.is_empty() {
            return Ok(false);
        }
        if full_rescan {
            if !std::fs::metadata(filter.root()).is_ok_and(|m| m.is_dir()) {
                return Err("File watcher root was deleted".into());
            }
            let mut active_wds = HashSet::new();
            self.register_tree_inner(
                filter.root(),
                filter,
                stop,
                false,
                false,
                0,
                None,
                Some(&mut active_wds),
            )?;
            if !stop.load(Ordering::Acquire) {
                self.prune_wds_not_in(&active_wds);
            }
        } else {
            for dir in dirs {
                if stop.load(Ordering::Acquire) {
                    return Ok(true);
                }
                self.register_tree_inner(&dir, filter, stop, false, false, 0, None, None)?;
            }
        }
        Ok(true)
    }

    pub fn watch_single_dir(&self, dir: &Path, is_root: bool) -> Result<WatchDescriptor, io::Error> {
        let mask = if is_root { ROOT_MASK } else { BASE_MASK };
        // Hold watches -> wd_to_path in fixed lock order so reader never sees an unknown wd.
        let mut watches = self
            .watches
            .lock()
            .map_err(|_| io::Error::other("inotify watches lock poisoned"))?;
        let wd = watches.add(dir, mask)?;
        if let Ok(mut map) = self.wd_to_path.lock() {
            map.insert(wd.clone(), dir.to_path_buf());
        }
        if is_root {
            if let Ok(mut slot) = self.root_wd.lock() {
                *slot = Some(wd.clone());
            }
        }
        Ok(wd)
    }

    fn format_watch_error(err: &io::Error) -> String {
        if err.raw_os_error() == Some(libc::ENOSPC) {
            "ENOSPC: inotify max_user_watches limit reached".to_string()
        } else {
            err.to_string()
        }
    }

    pub fn register_tree(
        &self,
        start: &Path,
        filter: &WatchFilter,
        stop: &AtomicBool,
        include_dir_meta: bool,
        max_synthesized: usize,
        synthesized: Option<&mut Vec<WatcherEvent>>,
    ) -> Result<CrawlOutcome, String> {
        let Ok(_guard) = self.recovery_lock.lock() else {
            return Ok(CrawlOutcome { overflowed: false });
        };
        self.register_tree_inner(
            start,
            filter,
            stop,
            false,
            include_dir_meta,
            max_synthesized,
            synthesized,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn register_tree_inner(
        &self,
        start: &Path,
        filter: &WatchFilter,
        stop: &AtomicBool,
        _initial_setup: bool,
        include_dir_meta: bool,
        max_synthesized: usize,
        mut synthesized: Option<&mut Vec<WatcherEvent>>,
        mut seen_wds: Option<&mut HashSet<WatchDescriptor>>,
    ) -> Result<CrawlOutcome, String> {
        let mut overflowed = false;
        if filter.is_shallow() {
            for (idx, dir) in filter.shallow_watch_dirs().into_iter().enumerate() {
                if stop.load(Ordering::Acquire) {
                    return Ok(CrawlOutcome { overflowed: false });
                }
                match self.watch_single_dir(&dir, idx == 0) {
                    Ok(wd) => {
                        if let Some(set) = seen_wds.as_deref_mut() {
                            set.insert(wd);
                        }
                    }
                    Err(err) => {
                        if idx == 0 || err.raw_os_error() == Some(libc::ENOSPC) {
                            return Err(Self::format_watch_error(&err));
                        }
                    }
                }
            }
            return Ok(CrawlOutcome { overflowed: false });
        }

        let root = filter.root();
        let start_is_root = start == root;
        // Never follow a replacement symlink on a dynamic subdirectory crawl.
        let start_meta = if start_is_root {
            std::fs::metadata(start)
        } else {
            std::fs::symlink_metadata(start)
        };
        let Ok(meta) = start_meta else {
            if start_is_root {
                return Err(format!("Watch directory does not exist: {}", start.display()));
            }
            return Ok(CrawlOutcome { overflowed: false });
        };
        if !meta.is_dir() {
            if start_is_root {
                return Err(format!("Watch path is not a directory: {}", start.display()));
            }
            return Ok(CrawlOutcome { overflowed: false });
        }

        let mut stack: Vec<PathBuf> = vec![start.to_path_buf()];
        while let Some(dir) = stack.pop() {
            if stop.load(Ordering::Acquire) {
                return Ok(CrawlOutcome { overflowed });
            }
            let is_root_dir = dir == root;
            match self.watch_single_dir(&dir, is_root_dir) {
                Ok(wd) => {
                    if let Some(set) = seen_wds.as_deref_mut() {
                        set.insert(wd);
                    }
                }
                Err(err) => {
                    // Only root failures and ENOSPC (watch limit exhaustion) are fatal;
                    // unreadable or vanished subfolders are skipped so the workspace stays watched.
                    if is_root_dir || err.raw_os_error() == Some(libc::ENOSPC) {
                        return Err(Self::format_watch_error(&err));
                    }
                    continue;
                }
            }
            let entries = match read_dir_nofollow(&dir, is_root_dir) {
                Ok(list) => list,
                Err(err) => {
                    if is_root_dir {
                        return Err(err.to_string());
                    }
                    continue;
                }
            };
            for (name, dt_is_dir, mut is_symlink) in entries {
                if stop.load(Ordering::Acquire) {
                    return Ok(CrawlOutcome { overflowed });
                }
                let child_path = dir.join(&name);
                // Apply path exclusions BEFORE probing or descending so ignored dirs are never opened.
                if filter.is_ignored(&child_path) {
                    continue;
                }
                let is_real_dir = match dt_is_dir {
                    Some(v) => v,
                    None => match std::fs::symlink_metadata(&child_path) {
                        Ok(m) => {
                            is_symlink = m.file_type().is_symlink();
                            m.is_dir()
                        }
                        Err(_) => continue,
                    },
                };
                if is_real_dir {
                    stack.push(child_path.clone());
                }
                if !overflowed {
                    if let Some(out) = synthesized.as_deref_mut() {
                        if filter.should_emit(&child_path) {
                            let Some(path_str) = child_path.to_str() else {
                                overflowed = true;
                                out.clear();
                                continue;
                            };
                            if out.len() >= max_synthesized {
                                overflowed = true;
                                out.clear();
                            } else {
                                let pub_is_dir = if include_dir_meta {
                                    Some(if is_symlink {
                                        std::fs::metadata(&child_path).is_ok_and(|m| m.is_dir())
                                    } else {
                                        is_real_dir
                                    })
                                } else {
                                    None
                                };
                                out.push(WatcherEvent {
                                    kind: "create",
                                    path: path_str.to_string(),
                                    is_directory: pub_is_dir,
                                });
                            }
                        }
                    }
                }
            }
        }
        Ok(CrawlOutcome { overflowed })
    }

    fn prune_wds_not_in(&self, keep: &HashSet<WatchDescriptor>) {
        // Hold watches -> wd_to_path in consistent lock order so no stale descriptor survives rescan.
        let Ok(mut watches) = self.watches.lock() else {
            return;
        };
        let Ok(mut map) = self.wd_to_path.lock() else {
            return;
        };
        let stale: Vec<WatchDescriptor> = map
            .keys()
            .filter(|wd| !keep.contains(*wd))
            .cloned()
            .collect();
        for wd in stale {
            map.remove(&wd);
            let _ = watches.remove(wd);
        }
    }

    fn detach_subtree(&self, prefix: &Path) -> Vec<(WatchDescriptor, PathBuf)> {
        let Ok(mut map) = self.wd_to_path.lock() else {
            return Vec::new();
        };
        let detached: Vec<(WatchDescriptor, PathBuf)> = map
            .iter()
            .filter(|(_, p)| p.starts_with(prefix))
            .map(|(wd, p)| (wd.clone(), p.clone()))
            .collect();
        for (wd, _) in &detached {
            map.remove(wd);
        }
        detached
    }

    fn reattach_subtree(
        &self,
        detached: Vec<(WatchDescriptor, PathBuf)>,
        old_prefix: &Path,
        new_prefix: &Path,
    ) {
        if let Ok(mut map) = self.wd_to_path.lock() {
            for (wd, old_path) in detached {
                let updated = old_path
                    .strip_prefix(old_prefix)
                    .map(|rel| new_prefix.join(rel))
                    .unwrap_or(old_path);
                map.insert(wd, updated);
            }
        }
    }

    fn remove_wds(&self, wds: Vec<(WatchDescriptor, PathBuf)>) {
        let Ok(mut watches) = self.watches.lock() else {
            return;
        };
        let Ok(map) = self.wd_to_path.lock() else {
            return;
        };
        for (wd, _) in wds {
            // If the moved-out directory returned before expiry, inotify_add_watch reused the same
            // descriptor and reinserted it into `wd_to_path`; never remove a live re-bound watch.
            if !map.contains_key(&wd) {
                let _ = watches.remove(wd);
            }
        }
    }

    fn prune_subtree(&self, prefix: &Path) {
        let Ok(mut watches) = self.watches.lock() else {
            return;
        };
        let Ok(mut map) = self.wd_to_path.lock() else {
            return;
        };
        let to_remove: Vec<WatchDescriptor> = map
            .iter()
            .filter(|(_, p)| p.starts_with(prefix))
            .map(|(wd, _)| wd.clone())
            .collect();
        for wd in to_remove {
            map.remove(&wd);
            let _ = watches.remove(wd);
        }
    }
}

pub fn start_linux_inotify(
    id: u64,
    filter: Arc<WatchFilter>,
    include_dir_meta: bool,
    stop: Arc<AtomicBool>,
    tx: mpsc::SyncSender<BatchItem>,
    overflow_pending: Arc<AtomicBool>,
    fatal_error: Arc<Mutex<Option<String>>>,
) -> Result<(Arc<LinuxInotifyState>, JoinHandle<()>), String> {
    let inotify = Inotify::init().map_err(|err| err.to_string())?;
    // SAFETY: creates a non-blocking close-on-exec eventfd for immediate poll teardown wakeup.
    let wake_fd = unsafe { libc::eventfd(0, libc::EFD_NONBLOCK | libc::EFD_CLOEXEC) };
    if wake_fd < 0 {
        return Err(io::Error::last_os_error().to_string());
    }
    let state = Arc::new(LinuxInotifyState {
        watches: Mutex::new(inotify.watches()),
        wd_to_path: Mutex::new(HashMap::new()),
        root_wd: Mutex::new(None),
        deferred_recovery: Mutex::new(DeferredWatchRecovery::default()),
        recovery_lock: Mutex::new(()),
        wake_fd,
    });
    state.register_tree_inner(filter.root(), &filter, &stop, true, false, 0, None, None)?;

    let reader_state = state.clone();
    let handle = thread::Builder::new()
        .name(format!("orca-inotify-{id}"))
        .spawn(move || {
            run_inotify_reader(
                inotify,
                reader_state,
                filter,
                include_dir_meta,
                stop,
                tx,
                overflow_pending,
                fatal_error,
            );
        })
        .map_err(|err| err.to_string())?;

    Ok((state, handle))
}

fn send_bounded(
    tx: &mpsc::SyncSender<BatchItem>,
    overflow_pending: &AtomicBool,
    fatal_error: &Mutex<Option<String>>,
    state: &LinuxInotifyState,
    item: BatchItem,
) -> bool {
    match tx.try_send(item) {
        Ok(()) => true,
        Err(mpsc::TrySendError::Full(dropped)) => {
            match dropped {
                BatchItem::CrawlNewDir(dir) => state.defer_crawl_dir(dir),
                BatchItem::Overflow => state.request_full_rescan(),
                BatchItem::RootDeleted => {
                    if let Ok(mut guard) = fatal_error.lock() {
                        *guard = Some("File watcher root was deleted".into());
                    }
                }
                BatchItem::WatchError(message) => {
                    if let Ok(mut guard) = fatal_error.lock() {
                        if guard.is_none() {
                            *guard = Some(message);
                        }
                    }
                }
                _ => {}
            }
            overflow_pending.store(true, Ordering::Release);
            true
        }
        Err(mpsc::TrySendError::Disconnected(_)) => false,
    }
}

struct PendingMove {
    old_path: PathBuf,
    detached: Vec<(WatchDescriptor, PathBuf)>,
    seen_at: Instant,
}

#[allow(clippy::too_many_arguments)]
fn run_inotify_reader(
    mut inotify: Inotify,
    state: Arc<LinuxInotifyState>,
    filter: Arc<WatchFilter>,
    include_dir_meta: bool,
    stop: Arc<AtomicBool>,
    tx: mpsc::SyncSender<BatchItem>,
    overflow_pending: Arc<AtomicBool>,
    fatal_error: Arc<Mutex<Option<String>>>,
) {
    let inotify_fd = inotify.as_raw_fd();
    let wake_fd = state.wake_fd;
    let mut buffer = vec![0u8; 64 * 1024];
    // Detach moved-out watch descriptors from live `wd_to_path` immediately on MOVED_FROM so
    // writes to an outside directory never emit under old in-tree names, and remove ONLY those
    // exact descriptors on expiry so a replacement directory at the same path is never pruned.
    let mut pending_moves: HashMap<u32, PendingMove> = HashMap::new();
    while !stop.load(Ordering::Acquire) {
        let now = Instant::now();
        let expired_cookies: Vec<u32> = pending_moves
            .iter()
            .filter(|(_, entry)| now.saturating_duration_since(entry.seen_at) >= PENDING_MOVE_GRACE)
            .map(|(cookie, _)| *cookie)
            .collect();
        for cookie in expired_cookies {
            if let Some(entry) = pending_moves.remove(&cookie) {
                state.remove_wds(entry.detached);
            }
        }
        let poll_timeout_ms = if pending_moves.is_empty() { -1 } else { 50 };
        let mut pfds = [
            libc::pollfd {
                fd: inotify_fd,
                events: libc::POLLIN,
                revents: 0,
            },
            libc::pollfd {
                fd: wake_fd,
                events: libc::POLLIN,
                revents: 0,
            },
        ];
        // SAFETY: pfds is a valid 2-element stack array of live fds owned by this subscription.
        let ready = unsafe { libc::poll(pfds.as_mut_ptr(), 2, poll_timeout_ms) };
        if ready < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            let _ = send_bounded(
                &tx,
                &overflow_pending,
                &fatal_error,
                &state,
                BatchItem::WatchError(format!("inotify poll failed: {err}")),
            );
            break;
        }
        if stop.load(Ordering::Acquire) || (pfds[1].revents & libc::POLLIN) != 0 {
            break;
        }
        if (pfds[0].revents & (libc::POLLERR | libc::POLLNVAL)) != 0 {
            let _ = send_bounded(
                &tx,
                &overflow_pending,
                &fatal_error,
                &state,
                BatchItem::WatchError("Linux inotify descriptor failed".into()),
            );
            break;
        }
        if (pfds[0].revents & libc::POLLIN) == 0 {
            continue;
        }
        let events = match inotify.read_events(&mut buffer) {
            Ok(evs) => evs,
            Err(err) if err.kind() == io::ErrorKind::WouldBlock => continue,
            Err(err) => {
                let _ = send_bounded(
                    &tx,
                    &overflow_pending,
                    &fatal_error,
                    &state,
                    BatchItem::WatchError(format!("inotify read failed: {err}")),
                );
                break;
            }
        };

        let mut batch_events: Vec<(EventMask, u32, WatchDescriptor, Option<std::ffi::OsString>)> =
            Vec::new();
        for ev in events {
            batch_events.push((
                ev.mask,
                ev.cookie,
                ev.wd,
                ev.name.map(std::ffi::OsStr::to_os_string),
            ));
        }

        for (mask, cookie, wd, name) in batch_events {
            if mask.contains(EventMask::Q_OVERFLOW) {
                state.request_full_rescan();
                if !send_bounded(&tx, &overflow_pending, &fatal_error, &state, BatchItem::Overflow) {
                    return;
                }
                continue;
            }
            if mask.intersects(EventMask::IGNORED | EventMask::UNMOUNT) {
                let is_root = state
                    .root_wd
                    .lock()
                    .ok()
                    .is_some_and(|slot| slot.as_ref() == Some(&wd));
                if let Ok(mut map) = state.wd_to_path.lock() {
                    map.remove(&wd);
                }
                if is_root {
                    let _ = send_bounded(
                        &tx,
                        &overflow_pending,
                        &fatal_error,
                        &state,
                        BatchItem::RootDeleted,
                    );
                    return;
                }
                continue;
            }
            let parent = {
                let first = state
                    .wd_to_path
                    .lock()
                    .ok()
                    .and_then(|map| map.get(&wd).cloned());
                if first.is_some() {
                    first
                } else {
                    // Serialize against an in-flight watch_single_dir(watches -> wd_to_path) so
                    // an event arriving right after inotify_add_watch never misses its map entry.
                    let _w = state.watches.lock();
                    state
                        .wd_to_path
                        .lock()
                        .ok()
                        .and_then(|map| map.get(&wd).cloned())
                }
            };
            let Some(parent) = parent else {
                continue;
            };
            if mask.intersects(EventMask::DELETE_SELF | EventMask::MOVE_SELF)
                && parent == filter.root()
            {
                let _ = send_bounded(
                    &tx,
                    &overflow_pending,
                    &fatal_error,
                    &state,
                    BatchItem::RootDeleted,
                );
                return;
            }
            let path = match name {
                Some(n) => parent.join(n),
                None => parent,
            };
            let is_dir = mask.contains(EventMask::ISDIR);

            // Track directory rename/move-out for BOTH recursive and shallow modes so moved-out
            // subtrees and shallow include parents never emit stale events from outside the root.
            if is_dir {
                if mask.contains(EventMask::MOVED_FROM) && cookie != 0 {
                    if filter.is_shallow() && filter.is_configured_shallow_include_parent(&path) {
                        state.prune_subtree(&path);
                        for inc_file in filter.configured_included_files_under(&path) {
                            if let Some(p_str) = inc_file.to_str() {
                                let _ = send_bounded(
                                    &tx,
                                    &overflow_pending,
                                    &fatal_error,
                                    &state,
                                    BatchItem::Event(WatcherEvent {
                                        kind: "delete",
                                        path: p_str.to_string(),
                                        is_directory: None,
                                    }),
                                );
                            }
                        }
                    } else if !filter.is_shallow() {
                        let detached = state.detach_subtree(&path);
                        pending_moves.insert(
                            cookie,
                            PendingMove {
                                old_path: path.clone(),
                                detached,
                                seen_at: Instant::now(),
                            },
                        );
                    }
                } else if mask.contains(EventMask::MOVED_TO) && cookie != 0 && !filter.is_shallow()
                {
                    if let Some(entry) = pending_moves.remove(&cookie) {
                        if filter.is_ignored(&path) {
                            state.remove_wds(entry.detached);
                        } else {
                            state.reattach_subtree(entry.detached, &entry.old_path, &path);
                        }
                    }
                } else if mask.contains(EventMask::DELETE)
                    && filter.is_shallow()
                    && filter.is_configured_shallow_include_parent(&path)
                {
                    state.prune_subtree(&path);
                    for inc_file in filter.configured_included_files_under(&path) {
                        if let Some(p_str) = inc_file.to_str() {
                            let _ = send_bounded(
                                &tx,
                                &overflow_pending,
                                &fatal_error,
                                &state,
                                BatchItem::Event(WatcherEvent {
                                    kind: "delete",
                                    path: p_str.to_string(),
                                    is_directory: None,
                                }),
                            );
                        }
                    }
                }
            }

            if is_dir
                && mask.intersects(EventMask::CREATE | EventMask::MOVED_TO)
                && filter.is_shallow_include_parent(&path)
            {
                // Hold recovery_lock so a concurrent full rescan cannot prune this newly added watch.
                let _rec_guard = state.recovery_lock.lock();
                if let Err(err) = state.watch_single_dir(&path, false) {
                    if !is_vanished_io_err(&err) {
                        let _ = send_bounded(
                            &tx,
                            &overflow_pending,
                            &fatal_error,
                            &state,
                            BatchItem::WatchError(LinuxInotifyState::format_watch_error(&err)),
                        );
                        return;
                    }
                }
                for sub in filter.shallow_watch_dirs() {
                    if sub.starts_with(&path) && sub != path {
                        if let Err(err) = state.watch_single_dir(&sub, false) {
                            if !is_vanished_io_err(&err) {
                                let _ = send_bounded(
                                    &tx,
                                    &overflow_pending,
                                    &fatal_error,
                                    &state,
                                    BatchItem::WatchError(LinuxInotifyState::format_watch_error(
                                        &err,
                                    )),
                                );
                                return;
                            }
                        }
                    }
                }
                drop(_rec_guard);
                for existing_file in filter.existing_included_files_under(&path) {
                    let Some(p_str) = existing_file.to_str() else {
                        let _ = send_bounded(
                            &tx,
                            &overflow_pending,
                            &fatal_error,
                            &state,
                            BatchItem::Overflow,
                        );
                        continue;
                    };
                    if !send_bounded(
                        &tx,
                        &overflow_pending,
                        &fatal_error,
                        &state,
                        BatchItem::Event(WatcherEvent {
                            kind: "create",
                            path: p_str.to_string(),
                            is_directory: if include_dir_meta { Some(false) } else { None },
                        }),
                    ) {
                        return;
                    }
                }
            }

            if !filter.should_emit(&path) {
                continue;
            }
            let Some(kind) = mask_to_kind(mask) else {
                continue;
            };
            if kind == "create"
                && !filter.is_shallow()
                && is_dir
                && !send_bounded(
                    &tx,
                    &overflow_pending,
                    &fatal_error,
                    &state,
                    BatchItem::CrawlNewDir(path.clone()),
                )
            {
                return;
            }
            let Some(path_str) = path.to_str() else {
                // Non-UTF-8 Linux filename cannot be losslessly serialized to JSON; trigger rescan.
                if !send_bounded(&tx, &overflow_pending, &fatal_error, &state, BatchItem::Overflow)
                {
                    return;
                }
                continue;
            };
            let is_directory = if include_dir_meta && kind != "delete" {
                // Match legacy Parcel host semantics: report stat-following isDirectory for symlinks.
                Some(std::fs::metadata(&path).map(|m| m.is_dir()).unwrap_or(is_dir))
            } else {
                None
            };
            if !send_bounded(
                &tx,
                &overflow_pending,
                &fatal_error,
                &state,
                BatchItem::Event(WatcherEvent {
                    kind,
                    path: path_str.to_string(),
                    is_directory,
                }),
            ) {
                return;
            }
        }
    }
}

fn mask_to_kind(mask: EventMask) -> Option<&'static str> {
    if mask.intersects(EventMask::CREATE | EventMask::MOVED_TO) {
        Some("create")
    } else if mask.intersects(EventMask::DELETE | EventMask::MOVED_FROM) {
        Some("delete")
    } else if mask.intersects(EventMask::MODIFY | EventMask::CLOSE_WRITE | EventMask::ATTRIB) {
        Some("update")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::WatcherSubscribeOptions;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "orca-inotify-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn deferred_recovery_dedupes_and_escalates_at_cap() {
        let mut rec = DeferredWatchRecovery::default();
        rec.defer_dir(PathBuf::from("/a"));
        rec.defer_dir(PathBuf::from("/a"));
        rec.defer_dir(PathBuf::from("/b"));
        let (full, dirs) = rec.take();
        assert!(!full);
        assert_eq!(dirs, vec![PathBuf::from("/a"), PathBuf::from("/b")]);

        for i in 0..=MAX_DEFERRED_CRAWL_DIRS {
            rec.defer_dir(PathBuf::from(format!("/d/{i}")));
        }
        let (full, dirs) = rec.take();
        assert!(full);
        assert!(dirs.is_empty());
    }

    #[test]
    fn dropped_crawl_new_dir_recovers_watches_after_queue_pressure() {
        let root = temp_dir("dropped-crawl");
        let opts = WatcherSubscribeOptions {
            mode: Some("recursive".into()),
            ..Default::default()
        };
        let filter = Arc::new(WatchFilter::new(root.clone(), &opts).unwrap());
        let stop = Arc::new(AtomicBool::new(false));
        let overflow_pending = Arc::new(AtomicBool::new(false));
        let fatal_error = Arc::new(Mutex::new(None));
        let (tx, _rx) = mpsc::sync_channel::<BatchItem>(1);

        let inotify = Inotify::init().unwrap();
        let state = LinuxInotifyState {
            watches: Mutex::new(inotify.watches()),
            wd_to_path: Mutex::new(HashMap::new()),
            root_wd: Mutex::new(None),
            deferred_recovery: Mutex::new(DeferredWatchRecovery::default()),
            recovery_lock: Mutex::new(()),
            wake_fd: -1,
        };
        state
            .register_tree(filter.root(), &filter, &stop, false, 0, None)
            .unwrap();

        // Fill the channel so CrawlNewDir is dropped.
        assert!(send_bounded(
            &tx,
            &overflow_pending,
            &fatal_error,
            &state,
            BatchItem::Overflow,
        ));

        let new_sub = filter.root().join("new_sub");
        let nested = new_sub.join("nested");
        std::fs::create_dir_all(&nested).unwrap();

        assert!(send_bounded(
            &tx,
            &overflow_pending,
            &fatal_error,
            &state,
            BatchItem::CrawlNewDir(new_sub.clone()),
        ));
        assert!(overflow_pending.load(Ordering::Acquire));

        // Also queue a vanished directory to verify recovery does not abort the subscription.
        state.defer_crawl_dir(filter.root().join("vanished_dir"));

        state.recover_deferred_watches(&filter, &stop).unwrap();

        let watched: Vec<PathBuf> = state
            .wd_to_path
            .lock()
            .unwrap()
            .values()
            .cloned()
            .collect();
        assert!(
            watched.contains(&new_sub),
            "expected recovered watch on {new_sub:?}, got {watched:?}"
        );
        assert!(
            watched.contains(&nested),
            "expected recovered watch on {nested:?}, got {watched:?}"
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
