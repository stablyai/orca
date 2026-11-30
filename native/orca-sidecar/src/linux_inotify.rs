use crate::filter::WatchFilter;
use crate::protocol::WatcherEvent;
use crate::watcher::BatchItem;
use inotify::{EventMask, Inotify, WatchDescriptor, WatchMask, Watches};
use std::collections::HashMap;
use std::io;
use std::os::fd::AsRawFd;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;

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

pub struct LinuxInotifyState {
    watches: Mutex<Watches>,
    wd_to_path: Mutex<HashMap<WatchDescriptor, PathBuf>>,
}

impl LinuxInotifyState {
    pub fn register_tree(
        &self,
        start: &Path,
        filter: &WatchFilter,
        include_dir_meta: bool,
        max_synthesized: usize,
        mut synthesized: Option<&mut Vec<WatcherEvent>>,
    ) -> Result<(), String> {
        let mut new_entries: Vec<(WatchDescriptor, PathBuf)> = Vec::new();
        if filter.is_shallow() {
            let wd = self.add_watch_raw(start, ROOT_MASK)?;
            new_entries.push((wd, start.to_path_buf()));
        } else {
            let root = filter.root();
            for entry in walkdir::WalkDir::new(start)
                .follow_links(false)
                .into_iter()
                .filter_entry(|e| e.depth() == 0 || !filter.is_ignored(e.path()))
            {
                let Ok(ent) = entry else {
                    continue;
                };
                let is_dir = ent.file_type().is_dir();
                if is_dir {
                    let mask = if ent.path() == root {
                        ROOT_MASK
                    } else {
                        BASE_MASK
                    };
                    match self.add_watch_raw(ent.path(), mask) {
                        Ok(wd) => new_entries.push((wd, ent.path().to_path_buf())),
                        Err(err) => {
                            if err.contains("ENOSPC") {
                                return Err(err);
                            }
                        }
                    }
                }
                if ent.depth() >= 1 {
                    if let Some(out) = synthesized.as_deref_mut() {
                        if filter.should_emit(ent.path()) {
                            if out.len() >= max_synthesized {
                                return Err(
                                    "synthesized directory crawl exceeded max_events_per_batch"
                                        .into(),
                                );
                            }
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
        if !new_entries.is_empty() {
            if let Ok(mut map) = self.wd_to_path.lock() {
                map.extend(new_entries);
            }
        }
        Ok(())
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
    tx: mpsc::Sender<BatchItem>,
) -> Result<Arc<LinuxInotifyState>, String> {
    let inotify = Inotify::init().map_err(|err| err.to_string())?;
    let state = Arc::new(LinuxInotifyState {
        watches: Mutex::new(inotify.watches()),
        wd_to_path: Mutex::new(HashMap::new()),
    });
    state.register_tree(filter.root(), &filter, false, 0, None)?;

    let reader_state = state.clone();
    thread::Builder::new()
        .name(format!("orca-inotify-{id}"))
        .spawn(move || {
            run_inotify_reader(inotify, reader_state, filter, include_dir_meta, stop, tx);
        })
        .map_err(|err| err.to_string())?;

    Ok(state)
}

fn run_inotify_reader(
    mut inotify: Inotify,
    state: Arc<LinuxInotifyState>,
    filter: Arc<WatchFilter>,
    include_dir_meta: bool,
    stop: Arc<AtomicBool>,
    tx: mpsc::Sender<BatchItem>,
) {
    let fd = inotify.as_raw_fd();
    let mut buffer = vec![0u8; 64 * 1024];
    while !stop.load(Ordering::Acquire) {
        let mut pfd = libc::pollfd {
            fd,
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: `pfd` is a valid stack-allocated pollfd for this thread's live inotify fd.
        let ready = unsafe { libc::poll(&mut pfd, 1, 100) };
        if ready < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            break;
        }
        if ready == 0 || (pfd.revents & libc::POLLIN) == 0 {
            continue;
        }
        let events = match inotify.read_events(&mut buffer) {
            Ok(evs) => evs,
            Err(err) if err.kind() == io::ErrorKind::WouldBlock => continue,
            Err(_) => {
                let _ = tx.send(BatchItem::Overflow);
                continue;
            }
        };
        for ev in events {
            if ev.mask.contains(EventMask::Q_OVERFLOW) {
                let _ = tx.send(BatchItem::Overflow);
                continue;
            }
            if ev.mask.contains(EventMask::IGNORED) {
                if let Ok(mut map) = state.wd_to_path.lock() {
                    map.remove(&ev.wd);
                }
                continue;
            }
            let parent = {
                let Ok(map) = state.wd_to_path.lock() else {
                    continue;
                };
                map.get(&ev.wd).cloned()
            };
            let Some(parent) = parent else {
                continue;
            };
            if ev.mask.intersects(EventMask::DELETE_SELF | EventMask::MOVE_SELF)
                && parent == filter.root()
            {
                let _ = tx.send(BatchItem::RootDeleted);
                return;
            }
            let path = match ev.name {
                Some(name) => parent.join(name),
                None => parent,
            };
            if !filter.should_emit(&path) {
                continue;
            }
            let Some(kind) = mask_to_kind(ev.mask) else {
                continue;
            };
            let is_dir = ev.mask.contains(EventMask::ISDIR);
            if kind == "create" && !filter.is_shallow() && is_dir {
                let _ = tx.send(BatchItem::CrawlNewDir(path.clone()));
            }
            let is_directory = if include_dir_meta && kind != "delete" {
                Some(is_dir)
            } else {
                None
            };
            let _ = tx.send(BatchItem::Event(WatcherEvent {
                kind,
                path: path.to_string_lossy().into_owned(),
                is_directory,
            }));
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
