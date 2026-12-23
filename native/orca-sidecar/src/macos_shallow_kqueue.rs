use crate::filter::WatchFilter;
use crate::protocol::WatcherEvent;
use crate::watcher::BatchItem;
use std::collections::HashMap;
use std::ffi::CString;
use std::io;
use std::os::fd::RawFd;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};

const DIR_NOTES: u32 = libc::NOTE_WRITE
    | libc::NOTE_EXTEND
    | libc::NOTE_ATTRIB
    | libc::NOTE_LINK
    | libc::NOTE_RENAME
    | libc::NOTE_DELETE
    | libc::NOTE_REVOKE;

pub(crate) const FILE_NOTES: u32 = libc::NOTE_WRITE
    | libc::NOTE_EXTEND
    | libc::NOTE_ATTRIB
    | libc::NOTE_RENAME
    | libc::NOTE_DELETE
    | libc::NOTE_REVOKE;

#[derive(Clone, Copy, PartialEq, Eq)]
struct FileSnap {
    dev: u64,
    ino: u64,
    size: u64,
    mtime: i64,
    mtime_nsec: i64,
    ctime: i64,
    ctime_nsec: i64,
    is_dir: bool,
}

pub(crate) struct OwnedFd(pub(crate) RawFd);

impl Drop for OwnedFd {
    fn drop(&mut self) {
        if self.0 >= 0 {
            // SAFETY: OwnedFd holds a unique open file descriptor.
            unsafe {
                libc::close(self.0);
            }
        }
    }
}

pub struct MacosShallowKqueue {
    stop: Arc<AtomicBool>,
    wake_write: Option<OwnedFd>,
    thread: Option<JoinHandle<()>>,
}

impl MacosShallowKqueue {
    pub fn stop(mut self) -> bool {
        self.stop.store(true, Ordering::Release);
        if let Some(ref fd) = self.wake_write {
            let byte: u8 = 1;
            // SAFETY: wake_write holds an open non-blocking pipe write end.
            unsafe {
                libc::write(fd.0, (&byte as *const u8).cast(), 1);
            }
        }
        let joined = self
            .thread
            .take()
            .is_none_or(|handle| handle.join().is_ok());
        self.wake_write = None;
        joined
    }
}

impl Drop for MacosShallowKqueue {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(ref fd) = self.wake_write {
            let byte: u8 = 1;
            // SAFETY: wake_write holds an open non-blocking pipe write end.
            unsafe {
                libc::write(fd.0, (&byte as *const u8).cast(), 1);
            }
        }
    }
}

pub(crate) fn open_evtonly(
    path: &Path,
    is_dir: bool,
    follow_symlinks: bool,
) -> io::Result<OwnedFd> {
    let c_path = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "path contains NUL"))?;
    let mut flags = libc::O_EVTONLY | libc::O_CLOEXEC;
    if is_dir {
        flags |= libc::O_DIRECTORY;
    }
    if !follow_symlinks {
        flags |= libc::O_NOFOLLOW;
    }
    // SAFETY: c_path is valid NUL-terminated UTF-8/bytes.
    let fd = unsafe { libc::open(c_path.as_ptr(), flags) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(OwnedFd(fd))
}

pub(crate) fn register_vnode(kq: RawFd, fd: RawFd, notes: u32) -> io::Result<()> {
    let kev = libc::kevent {
        ident: fd as usize,
        filter: libc::EVFILT_VNODE,
        flags: libc::EV_ADD | libc::EV_CLEAR,
        fflags: notes,
        data: 0,
        udata: std::ptr::null_mut(),
    };
    // SAFETY: valid kqueue descriptor and single kevent struct.
    let rc = unsafe { libc::kevent(kq, &kev, 1, std::ptr::null_mut(), 0, std::ptr::null()) };
    if rc < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn register_read(kq: RawFd, fd: RawFd) -> io::Result<()> {
    let kev = libc::kevent {
        ident: fd as usize,
        filter: libc::EVFILT_READ,
        flags: libc::EV_ADD | libc::EV_CLEAR,
        fflags: 0,
        data: 0,
        udata: std::ptr::null_mut(),
    };
    // SAFETY: valid kqueue descriptor and single kevent struct.
    let rc = unsafe { libc::kevent(kq, &kev, 1, std::ptr::null_mut(), 0, std::ptr::null()) };
    if rc < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

enum SnapOutcome {
    Present(FileSnap),
    Absent,
    Unreadable,
}

fn snapshot_included_path(path: &Path, filter: &WatchFilter, include_dir_meta: bool) -> SnapOutcome {
    if filter.has_symlink_ancestor_within_root(path) {
        return SnapOutcome::Absent;
    }
    let meta = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(err)
            if matches!(
                err.raw_os_error(),
                Some(libc::ENOENT) | Some(libc::ENOTDIR)
            ) || err.kind() == io::ErrorKind::NotFound =>
        {
            return SnapOutcome::Absent;
        }
        Err(_) => return SnapOutcome::Unreadable,
    };
    let is_dir = if meta.file_type().is_symlink() {
        if include_dir_meta {
            std::fs::metadata(path).is_ok_and(|m| m.is_dir())
        } else {
            false
        }
    } else {
        meta.is_dir()
    };
    SnapOutcome::Present(FileSnap {
        dev: meta.dev(),
        ino: meta.ino(),
        size: meta.len(),
        mtime: meta.mtime(),
        mtime_nsec: meta.mtime_nsec(),
        ctime: meta.ctime(),
        ctime_nsec: meta.ctime_nsec(),
        is_dir,
    })
}

fn dir_identity(path: &Path, follow_symlinks: bool) -> io::Result<(u64, u64)> {
    let meta = if follow_symlinks {
        std::fs::metadata(path)?
    } else {
        std::fs::symlink_metadata(path)?
    };
    if !meta.is_dir() {
        return Err(io::Error::new(io::ErrorKind::NotFound, "not a directory"));
    }
    Ok((meta.dev(), meta.ino()))
}

struct KqueueWatchSet {
    kq: OwnedFd,
    root_fd: Option<(OwnedFd, (u64, u64))>,
    dir_fds: HashMap<PathBuf, (OwnedFd, (u64, u64))>,
    file_fds: HashMap<PathBuf, (OwnedFd, (u64, u64))>,
    file_snaps: HashMap<PathBuf, Option<FileSnap>>,
}

impl KqueueWatchSet {
    fn sync_dirs(&mut self, filter: &WatchFilter) {
        let mut desired: HashMap<PathBuf, (u64, u64)> = HashMap::new();
        for sub in filter.shallow_subdirs() {
            if filter.is_ignored(sub) || filter.has_symlink_ancestor_within_root(sub) {
                continue;
            }
            if let Ok(id) = dir_identity(sub, false) {
                desired.insert(sub.clone(), id);
            }
        }
        self.dir_fds
            .retain(|path, (_, cur_id)| desired.get(path) == Some(cur_id));
        for (path, id) in desired {
            if !self.dir_fds.contains_key(&path) {
                if let Ok(fd) = open_evtonly(&path, true, false) {
                    if register_vnode(self.kq.0, fd.0, DIR_NOTES).is_ok() {
                        self.dir_fds.insert(path, (fd, id));
                    }
                }
            }
        }
    }

    fn sync_file_fd(&mut self, path: &Path, snap: Option<FileSnap>) {
        let Some(s) = snap else {
            self.file_fds.remove(path);
            return;
        };
        let target_id = (s.dev, s.ino);
        if self
            .file_fds
            .get(path)
            .is_some_and(|(_, existing_id)| *existing_id == target_id)
        {
            return;
        }
        self.file_fds.remove(path);
        if let Ok(fd) = open_evtonly(path, false, false) {
            if register_vnode(self.kq.0, fd.0, FILE_NOTES).is_ok() {
                self.file_fds.insert(path.to_path_buf(), (fd, target_id));
            }
        }
    }

    fn reconcile_files(
        &mut self,
        filter: &WatchFilter,
        include_dir_meta: bool,
        emit: &mut impl FnMut(BatchItem),
    ) {
        let paths: Vec<PathBuf> = filter
            .shallow_include_paths()
            .iter()
            .filter(|p| filter.should_emit(p))
            .cloned()
            .collect();
        for path in paths {
            let next = match snapshot_included_path(&path, filter, include_dir_meta) {
                SnapOutcome::Present(snap) => Some(snap),
                SnapOutcome::Absent => None,
                SnapOutcome::Unreadable => continue,
            };
            let prev = self.file_snaps.get(&path).copied().flatten();
            if next != prev {
                self.file_snaps.insert(path.clone(), next);
                self.sync_file_fd(&path, next);
                let kind = match (prev, next) {
                    (None, Some(_)) => "create",
                    (Some(_), None) => "delete",
                    (Some(_), Some(_)) => "update",
                    (None, None) => continue,
                };
                let is_directory = if include_dir_meta && kind != "delete" {
                    next.map(|s| s.is_dir)
                } else {
                    None
                };
                emit(BatchItem::Event(WatcherEvent {
                    kind,
                    path: path.to_string_lossy().into_owned(),
                    is_directory,
                }));
            } else {
                self.sync_file_fd(&path, next);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn start_macos_shallow_kqueue(
    filter: Arc<WatchFilter>,
    include_dir_meta: bool,
    stop: Arc<AtomicBool>,
    tx: mpsc::SyncSender<BatchItem>,
    overflow_pending: Arc<AtomicBool>,
    fatal_error: Arc<Mutex<Option<String>>>,
) -> Result<MacosShallowKqueue, String> {
    // SAFETY: kqueue() creates a new kernel event queue descriptor.
    let kq_raw = unsafe { libc::kqueue() };
    if kq_raw < 0 {
        return Err(format!("kqueue() failed: {}", io::Error::last_os_error()));
    }
    let kq = OwnedFd(kq_raw);
    // SAFETY: kq.0 is a valid newly opened kqueue descriptor.
    unsafe {
        libc::fcntl(kq.0, libc::F_SETFD, libc::FD_CLOEXEC);
    }

    let mut pipe_fds = [-1 as RawFd; 2];
    // SAFETY: pipe_fds is a 2-element stack array.
    if unsafe { libc::pipe(pipe_fds.as_mut_ptr()) } < 0 {
        return Err(format!("pipe() failed: {}", io::Error::last_os_error()));
    }
    let wake_read = OwnedFd(pipe_fds[0]);
    let wake_write = OwnedFd(pipe_fds[1]);
    for fd in [wake_read.0, wake_write.0] {
        // SAFETY: fd is a valid open pipe descriptor owned by this function.
        unsafe {
            libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
            let flags = libc::fcntl(fd, libc::F_GETFL);
            if flags >= 0 {
                libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
            }
        }
    }
    register_read(kq.0, wake_read.0).map_err(|err| format!("register wake pipe failed: {err}"))?;

    let root_id =
        dir_identity(filter.root(), true).map_err(|err| format!("Watch directory unavailable: {err}"))?;
    let root_fd = open_evtonly(filter.root(), true, true)
        .map_err(|err| format!("Failed to watch root directory: {err}"))?;
    register_vnode(kq.0, root_fd.0, DIR_NOTES)
        .map_err(|err| format!("Failed to register root vnode watch: {err}"))?;

    let mut watch_set = KqueueWatchSet {
        kq,
        root_fd: Some((root_fd, root_id)),
        dir_fds: HashMap::new(),
        file_fds: HashMap::new(),
        file_snaps: HashMap::new(),
    };
    watch_set.sync_dirs(&filter);
    for path in filter.shallow_include_paths() {
        if filter.should_emit(path) {
            let snap = match snapshot_included_path(path, &filter, include_dir_meta) {
                SnapOutcome::Present(s) => Some(s),
                SnapOutcome::Absent | SnapOutcome::Unreadable => None,
            };
            watch_set.file_snaps.insert(path.clone(), snap);
            watch_set.sync_file_fd(path, snap);
        }
    }

    let thread_stop = Arc::clone(&stop);
    let thread = thread::Builder::new()
        .name("orca-sidecar-kqueue".into())
        .spawn(move || {
            let _wake_read_guard = wake_read;
            let mut events = [libc::kevent {
                ident: 0,
                filter: 0,
                flags: 0,
                fflags: 0,
                data: 0,
                udata: std::ptr::null_mut(),
            }; 32];
            let timeout = libc::timespec {
                tv_sec: 2,
                tv_nsec: 0,
            };
            let mut send = |item: BatchItem| {
                crate::watcher::send_bounded(&tx, &overflow_pending, &fatal_error, item);
            };
            while !thread_stop.load(Ordering::Acquire) {
                // SAFETY: valid kqueue descriptor, stack event buffer, valid timespec.
                let n = unsafe {
                    libc::kevent(
                        watch_set.kq.0,
                        std::ptr::null(),
                        0,
                        events.as_mut_ptr(),
                        events.len() as i32,
                        &timeout,
                    )
                };
                if thread_stop.load(Ordering::Acquire) {
                    break;
                }
                if n < 0 {
                    let err = io::Error::last_os_error();
                    if err.kind() == io::ErrorKind::Interrupted {
                        continue;
                    }
                    send(BatchItem::WatchError(format!("kqueue wait failed: {err}")));
                    break;
                }
                // Check root existence and identity first.
                match dir_identity(filter.root(), true) {
                    Ok(cur_id) => {
                        let prev_id = watch_set.root_fd.as_ref().map(|(_, id)| *id);
                        if prev_id != Some(cur_id) {
                            watch_set.root_fd = open_evtonly(filter.root(), true, true)
                                .ok()
                                .and_then(|fd| {
                                    register_vnode(watch_set.kq.0, fd.0, DIR_NOTES)
                                        .ok()
                                        .map(|()| (fd, cur_id))
                                });
                            send(BatchItem::Overflow);
                        }
                    }
                    Err(err) if err.kind() == io::ErrorKind::NotFound => {
                        send(BatchItem::RootDeleted);
                        break;
                    }
                    Err(_) => {
                        // Transient permission/I/O error must not fabricate RootDeleted.
                        send(BatchItem::Overflow);
                        continue;
                    }
                }
                watch_set.sync_dirs(&filter);
                watch_set.reconcile_files(&filter, include_dir_meta, &mut send);
            }
        })
        .map_err(|err| format!("Failed to spawn macOS kqueue thread: {err}"))?;

    Ok(MacosShallowKqueue {
        stop,
        wake_write: Some(wake_write),
        thread: Some(thread),
    })
}
