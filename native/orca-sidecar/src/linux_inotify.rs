use crate::filter::WatchFilter;
use crate::protocol::WatcherEvent;
use crate::watcher::BatchItem;
use inotify::{EventMask, Inotify, WatchDescriptor, WatchMask, Watches};
use std::collections::HashMap;
use std::io;
use std::os::fd::{AsRawFd, RawFd};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};

const BASE_MASK: WatchMask = WatchMask::CREATE
    .union(WatchMask::DELETE)
    .union(WatchMask::MODIFY)
    .union(WatchMask::CLOSE_WRITE)
    .union(WatchMask::ATTRIB)
    .union(WatchMask::MOVED_FROM)
    .union(WatchMask::MOVED_TO)
    .union(WatchMask::ONLYDIR);

const ROOT_MASK: WatchMask = BASE_MASK
    .union(WatchMask::DELETE_SELF)
    .union(WatchMask::MOVE_SELF);

const MAX_DEFERRED_CRAWL_DIRS: usize = 256;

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

    pub fn recover_deferred_watches(
        &self,
        filter: &WatchFilter,
        stop: &AtomicBool,
    ) -> Result<(), String> {
        let Ok(_guard) = self.recovery_lock.lock() else {
            return Ok(());
        };
        if stop.load(Ordering::Acquire) {
            return Ok(());
        }
        let (full_rescan, dirs) = match self.deferred_recovery.lock() {
            Ok(mut recovery) => recovery.take(),
            Err(_) => return Ok(()),
        };
        if full_rescan {
            self.register_tree(filter.root(), filter, stop, false, 0, None)?;
        } else {
            for dir in dirs {
                if stop.load(Ordering::Acquire) {
                    return Ok(());
                }
                self.register_tree(&dir, filter, stop, false, 0, None)?;
            }
        }
        Ok(())
    }

    pub fn watch_single_dir(&self, dir: &Path, is_root: bool) -> Result<(), String> {
        let mask = if is_root { ROOT_MASK } else { BASE_MASK };
        let wd = self.add_watch_raw(dir, mask)?;
        if let Ok(mut map) = self.wd_to_path.lock() {
            map.insert(wd, dir.to_path_buf());
        }
        Ok(())
    }

    pub fn register_tree(
        &self,
        start: &Path,
        filter: &WatchFilter,
        stop: &AtomicBool,
        include_dir_meta: bool,
        max_synthesized: usize,
        mut synthesized: Option<&mut Vec<WatcherEvent>>,
    ) -> Result<CrawlOutcome, String> {
        let mut overflowed = false;
        if filter.is_shallow() {
            for (idx, dir) in filter.shallow_watch_dirs().into_iter().enumerate() {
                if stop.load(Ordering::Acquire) {
                    return Ok(CrawlOutcome { overflowed: false });
                }
                self.watch_single_dir(&dir, idx == 0)?;
            }
            return Ok(CrawlOutcome { overflowed: false });
        }

        let root = filter.root();
        for entry in walkdir::WalkDir::new(start)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| e.depth() == 0 || !filter.is_ignored(e.path()))
        {
            if stop.load(Ordering::Acquire) {
                return Ok(CrawlOutcome { overflowed });
            }
            let Ok(ent) = entry else {
                continue;
            };
            let is_dir = ent.file_type().is_dir();
            if !is_dir && synthesized.is_none() {
                continue;
            }
            if is_dir {
                let mask = if ent.path() == root {
                    ROOT_MASK
                } else {
                    BASE_MASK
                };
                match self.add_watch_raw(ent.path(), mask) {
                    Ok(wd) => {
                        // Insert immediately so concurrent events on this wd are never dropped.
                        if let Ok(mut map) = self.wd_to_path.lock() {
                            map.insert(wd, ent.path().to_path_buf());
                        }
                    }
                    Err(err) => {
                        if ent.path() == root || err.contains("ENOSPC") {
                            return Err(err);
                        }
                    }
                }
            }
            if ent.depth() >= 1 && !overflowed {
                if let Some(out) = synthesized.as_deref_mut() {
                    if filter.should_emit(ent.path()) {
                        if out.len() >= max_synthesized {
                            overflowed = true;
                            out.clear();
                        } else {
                            out.push(WatcherEvent {
                                kind: "create",
                                path: ent.path().to_string_lossy().into_owned(),
                                is_directory: if include_dir_meta { Some(is_dir) } else { None },
                            });
                        }
                    }
                }
            }
        }
        Ok(CrawlOutcome { overflowed })
    }

    fn prune_subtree(&self, prefix: &Path) {
        let removed_wds: Vec<WatchDescriptor> = if let Ok(mut map) = self.wd_to_path.lock() {
            let to_remove: Vec<WatchDescriptor> = map
                .iter()
                .filter(|(_, p)| p.starts_with(prefix))
                .map(|(wd, _)| wd.clone())
                .collect();
            for wd in &to_remove {
                map.remove(wd);
            }
            to_remove
        } else {
            return;
        };
        if let Ok(mut watches) = self.watches.lock() {
            for wd in removed_wds {
                let _ = watches.remove(wd);
            }
        }
    }

    fn rewrite_subtree_prefix(&self, old_prefix: &Path, new_prefix: &Path) {
        if let Ok(mut map) = self.wd_to_path.lock() {
            for path in map.values_mut() {
                if let Ok(rel) = path.strip_prefix(old_prefix) {
                    *path = new_prefix.join(rel);
                }
            }
        }
    }

    fn add_watch_raw(&self, path: &Path, mask: WatchMask) -> Result<WatchDescriptor, String> {
        let mut guard = self
            .watches
            .lock()
            .map_err(|_| "inotify watches lock poisoned".to_string())?;
        guard.add(path, mask).map_err(|err| {
            if err.raw_os_error() == Some(libc::ENOSPC) {
                "ENOSPC: inotify max_user_watches limit reached".to_string()
            } else {
                err.to_string()
            }
        })
    }
}

pub fn start_linux_inotify(
    id: u64,
    filter: Arc<WatchFilter>,
    include_dir_meta: bool,
    stop: Arc<AtomicBool>,
    tx: mpsc::SyncSender<BatchItem>,
    overflow_pending: Arc<AtomicBool>,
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
        deferred_recovery: Mutex::new(DeferredWatchRecovery::default()),
        recovery_lock: Mutex::new(()),
        wake_fd,
    });
    state.register_tree(filter.root(), &filter, &stop, false, 0, None)?;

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
            );
        })
        .map_err(|err| err.to_string())?;

    Ok((state, handle))
}

fn send_bounded(
    tx: &mpsc::SyncSender<BatchItem>,
    overflow_pending: &AtomicBool,
    state: &LinuxInotifyState,
    item: BatchItem,
) -> bool {
    match tx.try_send(item) {
        Ok(()) => true,
        Err(mpsc::TrySendError::Full(dropped)) => {
            match dropped {
                BatchItem::CrawlNewDir(dir) => state.defer_crawl_dir(dir),
                BatchItem::Overflow => state.request_full_rescan(),
                _ => {}
            }
            overflow_pending.store(true, Ordering::Release);
            true
        }
        Err(mpsc::TrySendError::Disconnected(_)) => false,
    }
}

fn run_inotify_reader(
    mut inotify: Inotify,
    state: Arc<LinuxInotifyState>,
    filter: Arc<WatchFilter>,
    include_dir_meta: bool,
    stop: Arc<AtomicBool>,
    tx: mpsc::SyncSender<BatchItem>,
    overflow_pending: Arc<AtomicBool>,
) {
    let inotify_fd = inotify.as_raw_fd();
    let wake_fd = state.wake_fd;
    let mut buffer = vec![0u8; 64 * 1024];
    while !stop.load(Ordering::Acquire) {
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
        let ready = unsafe { libc::poll(pfds.as_mut_ptr(), 2, -1) };
        if ready < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            break;
        }
        if stop.load(Ordering::Acquire) || (pfds[1].revents & libc::POLLIN) != 0 {
            break;
        }
        if (pfds[0].revents & (libc::POLLERR | libc::POLLNVAL)) != 0 {
            let _ = send_bounded(
                &tx,
                &overflow_pending,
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
                    &state,
                    BatchItem::WatchError(format!("inotify read failed: {err}")),
                );
                break;
            }
        };

        // Track dir MOVED_FROM cookies within this read batch to distinguish in-tree renames from move-outs.
        let mut moved_from_dirs: HashMap<u32, PathBuf> = HashMap::new();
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
                if !send_bounded(&tx, &overflow_pending, &state, BatchItem::Overflow) {
                    return;
                }
                continue;
            }
            if mask.contains(EventMask::IGNORED) {
                if let Ok(mut map) = state.wd_to_path.lock() {
                    map.remove(&wd);
                }
                continue;
            }
            let parent = {
                let Ok(map) = state.wd_to_path.lock() else {
                    continue;
                };
                map.get(&wd).cloned()
            };
            let Some(parent) = parent else {
                continue;
            };
            if mask.intersects(EventMask::DELETE_SELF | EventMask::MOVE_SELF)
                && parent == filter.root()
            {
                let _ = send_bounded(&tx, &overflow_pending, &state, BatchItem::RootDeleted);
                return;
            }
            let path = match name {
                Some(n) => parent.join(n),
                None => parent,
            };
            let is_dir = mask.contains(EventMask::ISDIR);

            // Track directory rename/move-out before filtering so moves into ignored dirs are pruned.
            if is_dir && !filter.is_shallow() {
                if mask.contains(EventMask::MOVED_FROM) && cookie != 0 {
                    moved_from_dirs.insert(cookie, path.clone());
                } else if mask.contains(EventMask::MOVED_TO) && cookie != 0 {
                    if let Some(old_path) = moved_from_dirs.remove(&cookie) {
                        if filter.is_ignored(&path) {
                            state.prune_subtree(&old_path);
                        } else {
                            state.rewrite_subtree_prefix(&old_path, &path);
                        }
                    }
                }
            }

            if is_dir
                && mask.intersects(EventMask::CREATE | EventMask::MOVED_TO)
                && filter.is_shallow_include_parent(&path)
            {
                let _ = state.watch_single_dir(&path, false);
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
                    &state,
                    BatchItem::CrawlNewDir(path.clone()),
                )
            {
                return;
            }
            let is_directory = if include_dir_meta && kind != "delete" {
                Some(is_dir)
            } else {
                None
            };
            if !send_bounded(
                &tx,
                &overflow_pending,
                &state,
                BatchItem::Event(WatcherEvent {
                    kind,
                    path: path.to_string_lossy().into_owned(),
                    is_directory,
                }),
            ) {
                return;
            }
        }

        // Any MOVED_FROM | ISDIR without a matching in-tree MOVED_TO left the watched tree: prune its watches.
        for (_, moved_out_path) in moved_from_dirs {
            state.prune_subtree(&moved_out_path);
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
            ignore: vec![],
            ignore_paths: vec![],
            ignore_globs: vec![],
            mode: Some("recursive".into()),
            include: vec![],
        };
        let filter = Arc::new(WatchFilter::new(root.clone(), &opts));
        let stop = Arc::new(AtomicBool::new(false));
        let overflow_pending = Arc::new(AtomicBool::new(false));
        let (tx, _rx) = mpsc::sync_channel::<BatchItem>(1);

        let inotify = Inotify::init().unwrap();
        let state = LinuxInotifyState {
            watches: Mutex::new(inotify.watches()),
            wd_to_path: Mutex::new(HashMap::new()),
            deferred_recovery: Mutex::new(DeferredWatchRecovery::default()),
            recovery_lock: Mutex::new(()),
            wake_fd: -1,
        };
        state
            .register_tree(filter.root(), &filter, &stop, false, 0, None)
            .unwrap();

        // Fill the channel so CrawlNewDir is dropped.
        assert!(send_bounded(&tx, &overflow_pending, &state, BatchItem::Overflow));

        let new_sub = filter.root().join("new_sub");
        let nested = new_sub.join("nested");
        std::fs::create_dir_all(&nested).unwrap();

        assert!(send_bounded(
            &tx,
            &overflow_pending,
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
