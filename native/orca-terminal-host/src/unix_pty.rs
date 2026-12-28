//! Async-signal-safe Unix PTY creation and child spawning without post-fork heap allocation.
//! Replaces `portable-pty`'s `pre_exec` FD directory walk (which allocates via `opendir`/`Vec`
//! after `fork()`, deadlocking static musl's `mallocng` under concurrent multithreaded spawns).

use crate::process_inspect;
use std::ffi::CString;
use std::fs::File;
use std::io;
use std::os::unix::io::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::sync::Mutex;

/// Serializes the brief `openpty`/`pipe`/`set_cloexec`/`fork` window in the parent so concurrent
/// spawn threads cannot leak a non-CLOEXEC `err_write` or PTY FD into a sibling child.
/// The child branch after `fork()` never touches this lock.
static FORK_FD_LOCK: Mutex<()> = Mutex::new(());

const STEP_SETSID: i32 = 1;
const STEP_TIOCSCTTY: i32 = 2;
const STEP_DUP2: i32 = 3;
const STEP_CHDIR: i32 = 4;
const STEP_EXEC: i32 = 5;

#[cfg(target_os = "linux")]
const CLOSE_RANGE_CLOEXEC: libc::c_uint = 1 << 2;

pub struct UnixPtyMaster {
    fd: OwnedFd,
}

impl UnixPtyMaster {
    pub fn as_raw_fd(&self) -> RawFd {
        self.fd.as_raw_fd()
    }

    pub fn resize(&self, cols: u16, rows: u16, pixels: [u16; 2]) -> Result<(), String> {
        let ws = libc::winsize {
            ws_row: rows.max(1),
            ws_col: cols.max(1),
            ws_xpixel: pixels[0],
            ws_ypixel: pixels[1],
        };
        // SAFETY: `self.fd` is a live PTY master descriptor owned by self, and `ws` is a valid winsize.
        #[allow(clippy::cast_lossless)]
        let rc = unsafe { libc::ioctl(self.fd.as_raw_fd(), libc::TIOCSWINSZ as _, &ws) };
        if rc < 0 {
            return Err(format!("resize failed: {}", io::Error::last_os_error()));
        }
        Ok(())
    }
}

pub struct UnixPtyChild {
    pid: libc::pid_t,
}

impl UnixPtyChild {
    pub fn process_id(&self) -> Option<u32> {
        u32::try_from(self.pid).ok().filter(|&p| p > 0)
    }

    pub fn wait(self) -> (u32, Option<u32>) {
        let mut status: libc::c_int = 0;
        loop {
            // SAFETY: `self.pid` is our direct child process from `fork()`.
            let rc = unsafe { libc::waitpid(self.pid, &mut status, 0) };
            if rc < 0 {
                if io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return (1, None);
            }
            if libc::WIFEXITED(status) {
                return (libc::WEXITSTATUS(status) as u32, None);
            }
            if libc::WIFSIGNALED(status) {
                return (0, Some(libc::WTERMSIG(status) as u32));
            }
            // Ignore non-terminal statuses (e.g. stopped/continued) and keep waiting to avoid zombies.
            continue;
        }
    }
}

pub struct UnixPtySpawnConfig<'a> {
    pub file: &'a str,
    pub args: &'a [String],
    pub cwd: Option<&'a str>,
    pub env: Option<&'a [(String, String)]>,
    pub name: Option<&'a str>,
    pub cols: u16,
    pub rows: u16,
    pub pixels: [u16; 2],
}

pub struct UnixPtySpawned {
    pub master: UnixPtyMaster,
    pub pts_name: Option<String>,
    pub writer_file: File,
    pub reader_file: File,
    pub child: UnixPtyChild,
}

fn set_cloexec(fd: RawFd) {
    // SAFETY: `fd` is a freshly created descriptor owned by this function.
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFD);
        if flags >= 0 {
            let _ = libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC);
        }
    }
}

pub(crate) fn dup_nonblocking_cloexec(fd: RawFd) -> io::Result<File> {
    // SAFETY: duplicating an open PTY master descriptor with FD_CLOEXEC set atomically.
    let dup_fd = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 0) };
    if dup_fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: reading and updating file status flags on our newly duplicated descriptor.
    let flags = unsafe { libc::fcntl(dup_fd, libc::F_GETFL) };
    if flags >= 0 {
        // SAFETY: setting O_NONBLOCK on our own descriptor.
        let _ = unsafe { libc::fcntl(dup_fd, libc::F_SETFL, flags | libc::O_NONBLOCK) };
    }
    // SAFETY: `dup_fd` is a freshly created, exclusively owned descriptor.
    Ok(unsafe { File::from_raw_fd(dup_fd) })
}

fn enable_pty_iutf8(fd: RawFd) {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        // SAFETY: `termios` is a plain C struct initialized by `tcgetattr`.
        let mut termios: libc::termios = unsafe { std::mem::zeroed() };
        // SAFETY: `fd` is our open PTY master descriptor.
        if unsafe { libc::tcgetattr(fd, &mut termios) } == 0 {
            termios.c_iflag |= libc::IUTF8;
            // SAFETY: applying IUTF8 flag to our owned PTY master descriptor.
            let _ = unsafe { libc::tcsetattr(fd, libc::TCSANOW, &termios) };
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let _ = fd;
}

fn build_unix_env_pairs(
    env: Option<&[(String, String)]>,
    cwd: Option<&str>,
    name: Option<&str>,
) -> Vec<(String, String)> {
    let mut pairs: Vec<(String, String)> = match env {
        Some(custom) => custom.to_vec(),
        None => std::env::vars().collect(),
    };

    let set_var = |pairs: &mut Vec<(String, String)>, key: &str, value: String| {
        if let Some(existing) = pairs.iter_mut().rev().find(|(k, _)| k == key) {
            existing.1 = value;
        } else {
            pairs.push((key.to_string(), value));
        }
    };

    let existing_term = pairs
        .iter()
        .rev()
        .find(|(k, _)| k == "TERM")
        .map(|(_, v)| v.as_str())
        .filter(|v| !v.is_empty());

    let effective_term = name
        .filter(|n| !n.is_empty())
        .or(existing_term)
        .unwrap_or("xterm-256color")
        .to_string();
    set_var(&mut pairs, "TERM", effective_term);

    if let Some(cwd_val) = cwd.filter(|c| !c.is_empty()) {
        // Mirror node-pty unixTerminal.js: preserve logical symlinked cwd in $PWD.
        set_var(&mut pairs, "PWD", cwd_val.to_string());
    }

    // Deduplicate keeping the last value per key so child `environ` stays compact and deterministic.
    let mut deduped: Vec<(String, String)> = Vec::with_capacity(pairs.len());
    for (k, v) in pairs {
        if k.is_empty() || k.contains('=') || k.contains('\0') || v.contains('\0') {
            continue;
        }
        if let Some(existing) = deduped.iter_mut().find(|(ek, _)| *ek == k) {
            existing.1 = v;
        } else {
            deduped.push((k, v));
        }
    }
    deduped
}

fn build_exec_candidates(file: &str, env_pairs: &[(String, String)]) -> Result<Vec<CString>, String> {
    if file.is_empty() {
        return Err("spawn_command failed for '': empty executable path".to_string());
    }
    if file.contains('/') {
        let c = CString::new(file)
            .map_err(|_| format!("spawn_command failed for '{file}': interior NUL byte"))?;
        return Ok(vec![c]);
    }
    let path_val = env_pairs
        .iter()
        .rev()
        .find(|(k, _)| k == "PATH")
        .map(|(_, v)| v.as_str())
        .filter(|v| !v.is_empty())
        .unwrap_or("/usr/bin:/bin");

    let mut out = Vec::new();
    for dir in path_val.split(':') {
        let candidate = if dir.is_empty() {
            format!("./{file}")
        } else if dir.ends_with('/') {
            format!("{dir}{file}")
        } else {
            format!("{dir}/{file}")
        };
        if let Ok(c) = CString::new(candidate) {
            out.push(c);
        }
    }
    if out.is_empty() {
        return Err(format!(
            "spawn_command failed for '{file}': no valid PATH candidates"
        ));
    }
    Ok(out)
}

fn query_close_fd_limit() -> libc::c_int {
    // Inspect the actual open FD table BEFORE `fork()` (safe to allocate here) so the post-fork
    // child only iterates up to the real highest open FD instead of 65,536 empty slots on macOS.
    #[cfg(target_os = "macos")]
    let fd_dir = "/dev/fd";
    #[cfg(not(target_os = "macos"))]
    let fd_dir = "/proc/self/fd";

    if let Ok(entries) = std::fs::read_dir(fd_dir) {
        let mut highest: libc::c_int = 3;
        for entry in entries.flatten() {
            if let Some(fd) = entry
                .file_name()
                .to_str()
                .and_then(|s| s.parse::<libc::c_int>().ok())
            {
                if fd > highest {
                    highest = fd;
                }
            }
        }
        return highest.saturating_add(32);
    }

    // SAFETY: `rlimit` is a plain C struct initialized by `getrlimit`.
    let mut rl: libc::rlimit = unsafe { std::mem::zeroed() };
    // SAFETY: querying RLIMIT_NOFILE before fork is safe.
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut rl) } == 0 {
        let cur = rl.rlim_cur.min(65_536);
        return (cur as libc::c_int).max(256);
    }
    4096
}

pub fn create_nonblocking_cloexec_pipe() -> io::Result<(OwnedFd, OwnedFd)> {
    #[cfg(target_os = "linux")]
    {
        let mut fds = [0 as libc::c_int; 2];
        // SAFETY: `fds` is a valid 2-element array for atomic `pipe2(2)`.
        if unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC | libc::O_NONBLOCK) } != 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: both pipe descriptors are freshly created and exclusively owned.
        Ok(unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) })
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _fork_guard = FORK_FD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut fds = [0 as libc::c_int; 2];
        // SAFETY: `fds` is a valid 2-element array for `pipe(2)`.
        if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        for &fd in &fds {
            set_cloexec(fd);
            // SAFETY: setting O_NONBLOCK on our freshly created pipe descriptor.
            unsafe {
                let fl = libc::fcntl(fd, libc::F_GETFL);
                if fl >= 0 {
                    libc::fcntl(fd, libc::F_SETFL, fl | libc::O_NONBLOCK);
                }
            }
        }
        // SAFETY: both pipe descriptors are freshly created and exclusively owned.
        Ok(unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) })
    }
}

fn create_cloexec_pipe() -> io::Result<(OwnedFd, OwnedFd)> {
    let mut fds = [0 as libc::c_int; 2];
    #[cfg(target_os = "linux")]
    {
        // SAFETY: `fds` is a valid 2-element array for atomic `pipe2(2)`.
        if unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC) } != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        // SAFETY: `fds` is a valid 2-element array for `pipe(2)` (caller holds FORK_FD_LOCK).
        if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        set_cloexec(fds[0]);
        set_cloexec(fds[1]);
    }
    // SAFETY: both pipe descriptors are freshly created and exclusively owned.
    let read_fd = unsafe { OwnedFd::from_raw_fd(fds[0]) };
    // SAFETY: See above.
    let mut write_fd = unsafe { OwnedFd::from_raw_fd(fds[1]) };
    if write_fd.as_raw_fd() <= 2 {
        // Relocate the exec-error write FD above 0..=2 so post-fork dup2(slave, 0..=2) can never clobber it.
        // SAFETY: `write_fd` is a valid open descriptor; F_DUPFD_CLOEXEC duplicates it to >= 3.
        let relocated = unsafe { libc::fcntl(write_fd.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 3) };
        if relocated < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `relocated` is a freshly duplicated descriptor owned by this function.
        write_fd = unsafe { OwnedFd::from_raw_fd(relocated) };
    }
    Ok((read_fd, write_fd))
}

#[inline]
unsafe fn write_child_error_and_exit(err_write_fd: RawFd, step: i32, errno: i32) -> ! {
    let mut buf = [0u8; 8];
    let step_bytes = step.to_ne_bytes();
    let errno_bytes = errno.to_ne_bytes();
    buf[0..4].copy_from_slice(&step_bytes);
    buf[4..8].copy_from_slice(&errno_bytes);
    let mut written = 0usize;
    while written < buf.len() {
        // SAFETY: async-signal-safe `write(2)` onto our error pipe before `_exit`.
        let n = libc::write(
            err_write_fd,
            buf.as_ptr().add(written).cast::<libc::c_void>(),
            buf.len() - written,
        );
        if n < 0 {
            if last_errno() == libc::EINTR {
                continue;
            }
            break;
        }
        if n == 0 {
            break;
        }
        written += n as usize;
    }
    // SAFETY: async-signal-safe termination of failed child process.
    libc::_exit(127);
}

#[inline]
unsafe fn last_errno() -> i32 {
    #[cfg(target_os = "macos")]
    {
        *libc::__error()
    }
    #[cfg(target_os = "linux")]
    {
        *libc::__errno_location()
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        libc::EIO
    }
}

#[inline]
unsafe fn close_extra_fds_post_fork(err_write_fd: RawFd, max_fd: libc::c_int) {
    #[cfg(target_os = "linux")]
    {
        // Prefer raw `SYS_close_range` with CLOSE_RANGE_CLOEXEC so we never link glibc 2.34's
        // wrapper and keep `err_write_fd` open until `execve` succeeds. Pass c_ulong to match C varargs ABI.
        let rc = libc::syscall(
            libc::SYS_close_range,
            3 as libc::c_ulong,
            libc::c_uint::MAX as libc::c_ulong,
            CLOSE_RANGE_CLOEXEC as libc::c_ulong,
        );
        if rc == 0 {
            return;
        }
        // Older Linux kernels (5.9..5.10) support close_range with flags = 0 (close immediately).
        if err_write_fd > 3 {
            let rc1 = libc::syscall(
                libc::SYS_close_range,
                3 as libc::c_ulong,
                (err_write_fd - 1) as libc::c_ulong,
                0 as libc::c_ulong,
            );
            let rc2 = libc::syscall(
                libc::SYS_close_range,
                (err_write_fd + 1) as libc::c_ulong,
                libc::c_uint::MAX as libc::c_ulong,
                0 as libc::c_ulong,
            );
            if rc1 == 0 && rc2 == 0 {
                return;
            }
        } else if err_write_fd == 3 {
            let rc2 = libc::syscall(
                libc::SYS_close_range,
                4 as libc::c_ulong,
                libc::c_uint::MAX as libc::c_ulong,
                0 as libc::c_ulong,
            );
            if rc2 == 0 {
                return;
            }
        }
    }
    let mut fd = 3;
    while fd < max_fd {
        if fd != err_write_fd {
            let _ = libc::close(fd);
        }
        fd += 1;
    }
}

pub fn spawn_unix_pty(cfg: UnixPtySpawnConfig<'_>) -> Result<UnixPtySpawned, String> {
    let cwd_cstr = match cfg.cwd.filter(|c| !c.is_empty()) {
        Some(cwd) => {
            let meta = std::fs::metadata(cwd)
                .map_err(|err| format!("working directory '{cwd}' unavailable: {err}"))?;
            if !meta.is_dir() {
                return Err(format!("working directory '{cwd}' is not a directory"));
            }
            Some(
                CString::new(cwd)
                    .map_err(|_| format!("working directory '{cwd}' contains interior NUL byte"))?,
            )
        }
        None => None,
    };

    let env_pairs = build_unix_env_pairs(cfg.env, cfg.cwd, cfg.name);
    let exec_candidates = build_exec_candidates(cfg.file, &env_pairs)?;

    let mut argv_cstrs = Vec::with_capacity(1 + cfg.args.len());
    argv_cstrs.push(
        CString::new(cfg.file)
            .map_err(|_| format!("spawn_command failed for '{}': interior NUL byte", cfg.file))?,
    );
    for arg in cfg.args {
        argv_cstrs.push(
            CString::new(arg.as_str())
                .map_err(|_| format!("spawn_command failed for '{}': arg contains NUL", cfg.file))?,
        );
    }
    let mut argv_ptrs: Vec<*const libc::c_char> = argv_cstrs.iter().map(|s| s.as_ptr()).collect();
    argv_ptrs.push(std::ptr::null());

    let mut env_cstrs = Vec::with_capacity(env_pairs.len());
    for (k, v) in &env_pairs {
        if let Ok(c) = CString::new(format!("{k}={v}")) {
            env_cstrs.push(c);
        }
    }
    let mut env_ptrs: Vec<*const libc::c_char> = env_cstrs.iter().map(|s| s.as_ptr()).collect();
    env_ptrs.push(std::ptr::null());

    let exec_ptrs: Vec<*const libc::c_char> = exec_candidates.iter().map(|s| s.as_ptr()).collect();
    let cwd_ptr = cwd_cstr.as_ref().map_or(std::ptr::null(), |c| c.as_ptr());

    let mut master_raw: libc::c_int = -1;
    let mut slave_raw: libc::c_int = -1;
    let mut ws = libc::winsize {
        ws_row: cfg.rows.max(1),
        ws_col: cfg.cols.max(1),
        ws_xpixel: cfg.pixels[0],
        ws_ypixel: cfg.pixels[1],
    };

    let (master_fd, writer_file, reader_file, err_read, err_write, slave_fd, pid) = {
        let _fork_guard = FORK_FD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // SAFETY: `openpty` initializes `master_raw` and `slave_raw` using `ws`.
        #[allow(clippy::unnecessary_mut_passed)]
        let openpty_rc = unsafe {
            libc::openpty(
                &mut master_raw,
                &mut slave_raw,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut ws,
            )
        };
        if openpty_rc != 0 {
            return Err(format!("openpty failed: {}", io::Error::last_os_error()));
        }
        set_cloexec(master_raw);
        set_cloexec(slave_raw);
        // SAFETY: `master_raw` and `slave_raw` are freshly allocated descriptors owned by this function.
        let master_fd = unsafe { OwnedFd::from_raw_fd(master_raw) };
        // SAFETY: See above.
        let slave_fd = unsafe { OwnedFd::from_raw_fd(slave_raw) };

        enable_pty_iutf8(master_fd.as_raw_fd());
        let writer_file = dup_nonblocking_cloexec(master_fd.as_raw_fd())
            .map_err(|err| format!("dup PTY writer FD failed: {err}"))?;
        let reader_file = dup_nonblocking_cloexec(master_fd.as_raw_fd())
            .map_err(|err| format!("dup PTY reader FD failed: {err}"))?;
        let (err_read, err_write) =
            create_cloexec_pipe().map_err(|err| format!("create exec error pipe failed: {err}"))?;

        let master_num = master_fd.as_raw_fd();
        let slave_num = slave_fd.as_raw_fd();
        let err_read_num = err_read.as_raw_fd();
        let err_write_num = err_write.as_raw_fd();
        let max_fd = query_close_fd_limit()
            .max(master_num + 1)
            .max(slave_num + 1)
            .max(err_write_num + 1);

        // SAFETY: All heap allocations completed before `fork()`. The child branch invokes strictly
        // async-signal-safe syscalls before `execve` or `_exit(127)`.
        let pid = unsafe { libc::fork() };
        if pid < 0 {
            return Err(format!(
                "spawn_command failed for '{}': {}",
                cfg.file,
                io::Error::last_os_error()
            ));
        }

        if pid == 0 {
            // SAFETY: Child process after `fork()`. Only async-signal-safe syscalls are called below.
            unsafe {
                let signals = [
                    libc::SIGCHLD,
                    libc::SIGHUP,
                    libc::SIGINT,
                    libc::SIGQUIT,
                    libc::SIGTERM,
                    libc::SIGALRM,
                    libc::SIGPIPE,
                    libc::SIGTSTP,
                    libc::SIGTTIN,
                    libc::SIGTTOU,
                ];
                for sig in signals {
                    libc::signal(sig, libc::SIG_DFL);
                }
                let mut empty_set: libc::sigset_t = std::mem::zeroed();
                libc::sigemptyset(&mut empty_set);
                libc::sigprocmask(libc::SIG_SETMASK, &empty_set, std::ptr::null_mut());

                if libc::setsid() < 0 {
                    write_child_error_and_exit(err_write_num, STEP_SETSID, last_errno());
                }
                #[allow(clippy::cast_lossless)]
                if libc::ioctl(slave_num, libc::TIOCSCTTY as _, 0 as libc::c_int) < 0 {
                    write_child_error_and_exit(err_write_num, STEP_TIOCSCTTY, last_errno());
                }
                for target_fd in 0..=2 {
                    if slave_num == target_fd {
                        // dup2(fd, fd) is a no-op that preserves FD_CLOEXEC; clear it explicitly.
                        if libc::fcntl(target_fd, libc::F_SETFD, 0) < 0 {
                            write_child_error_and_exit(err_write_num, STEP_DUP2, last_errno());
                        }
                        continue;
                    }
                    loop {
                        if libc::dup2(slave_num, target_fd) >= 0 {
                            break;
                        }
                        let e = last_errno();
                        if e != libc::EINTR {
                            write_child_error_and_exit(err_write_num, STEP_DUP2, e);
                        }
                    }
                }
                if master_num > 2 {
                    let _ = libc::close(master_num);
                }
                if err_read_num > 2 {
                    let _ = libc::close(err_read_num);
                }
                if slave_num > 2 {
                    let _ = libc::close(slave_num);
                }
                close_extra_fds_post_fork(err_write_num, max_fd);

                if !cwd_ptr.is_null() && libc::chdir(cwd_ptr) != 0 {
                    write_child_error_and_exit(err_write_num, STEP_CHDIR, last_errno());
                }

                let mut preferred_errno: i32 = libc::ENOENT;
                for &cand in &exec_ptrs {
                    libc::execve(cand, argv_ptrs.as_ptr(), env_ptrs.as_ptr());
                    let e = last_errno();
                    if preferred_errno == libc::ENOENT
                        || (preferred_errno == libc::ENOTDIR && e != libc::ENOENT)
                    {
                        preferred_errno = e;
                    }
                }
                write_child_error_and_exit(err_write_num, STEP_EXEC, preferred_errno);
            }
        }
        (
            master_fd,
            writer_file,
            reader_file,
            err_read,
            err_write,
            slave_fd,
            pid,
        )
    };
    let pts_name = process_inspect::pty_slave_path(master_fd.as_raw_fd());

    // Parent process: close slave & error-pipe write end, then observe exec outcome.
    drop(slave_fd);
    drop(err_write);

    let mut err_buf = [0u8; 8];
    let mut read_total = 0usize;
    while read_total < err_buf.len() {
        // SAFETY: `err_read` is our owned read end of the exec-error pipe.
        let n = unsafe {
            libc::read(
                err_read.as_raw_fd(),
                err_buf.as_mut_ptr().add(read_total).cast::<libc::c_void>(),
                err_buf.len() - read_total,
            )
        };
        if n == 0 {
            break;
        }
        if n < 0 {
            if io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
                continue;
            }
            break;
        }
        read_total += n as usize;
    }
    drop(err_read);

    if read_total > 0 {
        // Reap the failed child synchronously so we never leak a zombie.
        let mut status: libc::c_int = 0;
        loop {
            // SAFETY: `pid` is our direct child process that exited via `_exit(127)`.
            let rc = unsafe { libc::waitpid(pid, &mut status, 0) };
            if rc >= 0 || io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                break;
            }
        }
        if read_total < 8 {
            return Err(format!(
                "spawn_command failed for '{}': truncated exec error pipe ({read_total} bytes)",
                cfg.file
            ));
        }
        let step = i32::from_ne_bytes([err_buf[0], err_buf[1], err_buf[2], err_buf[3]]);
        let errno = i32::from_ne_bytes([err_buf[4], err_buf[5], err_buf[6], err_buf[7]]);
        let os_err = io::Error::from_raw_os_error(errno);
        let stage = match step {
            STEP_SETSID => "setsid",
            STEP_TIOCSCTTY => "TIOCSCTTY",
            STEP_DUP2 => "dup2",
            STEP_CHDIR => "chdir",
            _ => "execve",
        };
        return Err(format!(
            "spawn_command failed for '{}' ({stage}): {os_err}",
            cfg.file
        ));
    }

    // Ensure `CString` vectors outlive the parent path (already dropped safely after fork).
    drop((argv_cstrs, env_cstrs, exec_candidates, cwd_cstr));

    Ok(UnixPtySpawned {
        master: UnixPtyMaster { fd: master_fd },
        pts_name,
        writer_file,
        reader_file,
        child: UnixPtyChild { pid },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    #[test]
    fn resolves_default_term_and_explicit_name() {
        let default_env = build_unix_env_pairs(Some(&[("PATH".into(), "/bin".into())]), None, None);
        assert!(default_env
            .iter()
            .any(|(k, v)| k == "TERM" && v == "xterm-256color"));

        let named_env = build_unix_env_pairs(
            Some(&[("TERM".into(), "dumb".into())]),
            Some("/tmp"),
            Some("xterm-kitty"),
        );
        assert!(named_env
            .iter()
            .any(|(k, v)| k == "TERM" && v == "xterm-kitty"));
        assert!(named_env.iter().any(|(k, v)| k == "PWD" && v == "/tmp"));
    }

    #[test]
    fn rejects_nonexistent_executable_without_leaking_zombie() {
        let res = spawn_unix_pty(UnixPtySpawnConfig {
            file: "/nonexistent/orca-definitely-missing-binary",
            args: &[],
            cwd: None,
            env: Some(&[("PATH".into(), "/usr/bin:/bin".into())]),
            name: None,
            cols: 80,
            rows: 24,
            pixels: [0, 0],
        });
        let err = match res {
            Ok(_) => panic!("expected spawn failure"),
            Err(e) => e,
        };
        assert!(err.contains("spawn_command failed"), "unexpected err: {err}");
    }

    #[test]
    fn concurrent_multithreaded_spawns_under_allocator_churn_do_not_deadlock() {
        let stop = Arc::new(AtomicBool::new(false));
        let mut churners = Vec::new();
        for _ in 0..4 {
            let stop_ref = Arc::clone(&stop);
            churners.push(std::thread::spawn(move || {
                while !stop_ref.load(Ordering::Relaxed) {
                    let v: Vec<String> = (0..64).map(|i| format!("alloc-churn-{i}")).collect();
                    std::hint::black_box(v);
                }
            }));
        }

        let mut workers = Vec::new();
        for w in 0..4 {
            workers.push(std::thread::spawn(move || {
                for iter in 0..12 {
                    let marker = format!("OK_{w}_{iter}");
                    let mut spawned = spawn_unix_pty(UnixPtySpawnConfig {
                        file: "/bin/sh",
                        args: &["-c".into(), format!("printf '{marker}\\n'")],
                        cwd: None,
                        env: Some(&[("PATH".into(), "/usr/bin:/bin".into())]),
                        name: Some("xterm-256color"),
                        cols: 80,
                        rows: 24,
                        pixels: [0, 0],
                    })
                    .expect("spawn_unix_pty should succeed");
                    let mut out = Vec::new();
                    let mut buf = [0u8; 256];
                    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
                    while std::time::Instant::now() < deadline {
                        match spawned.reader_file.read(&mut buf) {
                            Ok(0) => break,
                            Ok(n) => {
                                out.extend_from_slice(&buf[..n]);
                                if String::from_utf8_lossy(&out).contains(&marker) {
                                    break;
                                }
                            }
                            Err(ref e) if e.kind() == io::ErrorKind::WouldBlock => {
                                std::thread::sleep(std::time::Duration::from_millis(2));
                            }
                            Err(_) => break,
                        }
                    }
                    let (code, sig) = spawned.child.wait();
                    assert_eq!((code, sig), (0, None));
                    let text = String::from_utf8_lossy(&out);
                    assert!(text.contains(&marker), "expected {marker}, got {text:?}");
                }
            }));
        }

        for h in workers {
            h.join().expect("worker thread panicked");
        }
        stop.store(true, Ordering::Relaxed);
        for h in churners {
            h.join().expect("churn thread panicked");
        }
    }

    #[test]
    fn child_resets_sigpipe_to_default() {
        let spawned = spawn_unix_pty(UnixPtySpawnConfig {
            file: "/bin/sh",
            args: &["-c".into(), "yes | head -n 1 >/dev/null".into()],
            cwd: None,
            env: Some(&[("PATH".into(), "/usr/bin:/bin".into())]),
            name: None,
            cols: 80,
            rows: 24,
            pixels: [0, 0],
        })
        .expect("spawn should succeed");
        let (code, _) = spawned.child.wait();
        assert_eq!(code, 0);
    }
}
