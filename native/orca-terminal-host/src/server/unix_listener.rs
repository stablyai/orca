use super::AcceptedConnection;
use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// Output already in the socket still prints after Ctrl+C, and Linux holds about 208 KB by default.
#[cfg(target_os = "linux")]
fn limit_unread_output(fd: std::os::fd::RawFd) {
    // Linux doubles this.
    let bytes: libc::c_int = 32 * 1024;
    // SAFETY: `fd` is a live socket and `bytes` outlives the call. On failure the default stays.
    unsafe {
        libc::setsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_SNDBUF,
            (&raw const bytes).cast(),
            std::mem::size_of_val(&bytes) as libc::socklen_t,
        );
    }
}

struct SharedUnixStream(Arc<std::os::unix::net::UnixStream>);

impl Read for SharedUnixStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        (&*self.0).read(buf)
    }
}

impl Write for SharedUnixStream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        (&*self.0).write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        (&*self.0).flush()
    }
}

fn set_fd_cloexec_nonblock(fd: std::os::unix::io::RawFd) {
    // SAFETY: fd is a valid pipe descriptor owned by PlatformListener.
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFD);
        if flags >= 0 {
            libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC);
        }
        let status = libc::fcntl(fd, libc::F_GETFL);
        if status >= 0 {
            libc::fcntl(fd, libc::F_SETFL, status | libc::O_NONBLOCK);
        }
    }
}

pub struct PlatformListener {
    listener: std::os::unix::net::UnixListener,
    socket_path: std::path::PathBuf,
    wake_read_fd: std::os::unix::io::RawFd,
    wake_write_fd: Arc<Mutex<Option<std::os::unix::io::RawFd>>>,
}

impl Drop for PlatformListener {
    fn drop(&mut self) {
        let write_fd = {
            let mut guard = self.wake_write_fd.lock().unwrap_or_else(|e| e.into_inner());
            guard.take()
        };
        // SAFETY: wake_read_fd and wake_write_fd are owned pipe descriptors created by bind().
        unsafe {
            libc::close(self.wake_read_fd);
            if let Some(fd) = write_fd {
                libc::close(fd);
            }
        }
    }
}

impl PlatformListener {
    pub fn bind(endpoint: &str) -> Result<Self, (i32, String)> {
        use std::ffi::CString;
        use std::os::unix::net::{UnixListener, UnixStream};

        let socket_path = std::path::PathBuf::from(endpoint);
        if socket_path.exists() {
            // Never clobber an already-running detached PTY host.
            if UnixStream::connect(&socket_path).is_ok() {
                return Err((2, format!("endpoint {endpoint} is already occupied")));
            }
            let _ = std::fs::remove_file(&socket_path);
        }
        let listener = UnixListener::bind(&socket_path)
            .map_err(|err| (1, format!("bind unix socket {endpoint}: {err}")))?;
        if let Ok(c_path) = CString::new(endpoint) {
            // SAFETY: c_path is a NUL-terminated path string; chmod restricts socket to owner only.
            unsafe {
                libc::chmod(c_path.as_ptr(), 0o600);
            }
        }
        listener
            .set_nonblocking(true)
            .map_err(|err| (1, format!("set_nonblocking on {endpoint}: {err}")))?;
        let mut wake_fds = [0 as std::os::unix::io::RawFd; 2];
        // SAFETY: wake_fds has space for 2 pipe descriptors.
        if unsafe { libc::pipe(wake_fds.as_mut_ptr()) } != 0 {
            let err = io::Error::last_os_error();
            let _ = std::fs::remove_file(&socket_path);
            return Err((1, format!("create wakeup pipe: {err}")));
        }
        set_fd_cloexec_nonblock(wake_fds[0]);
        set_fd_cloexec_nonblock(wake_fds[1]);
        Ok(Self {
            listener,
            socket_path,
            wake_read_fd: wake_fds[0],
            wake_write_fd: Arc::new(Mutex::new(Some(wake_fds[1]))),
        })
    }

    pub fn wake_handle(&self) -> Arc<dyn Fn() + Send + Sync> {
        let wake_write_fd = Arc::clone(&self.wake_write_fd);
        Arc::new(move || {
            let guard = wake_write_fd.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(fd) = *guard {
                let byte: u8 = 1;
                // SAFETY: fd is held open under the mutex; non-blocking write wakes poll(2).
                unsafe {
                    let _ = libc::write(fd, (&byte as *const u8).cast::<libc::c_void>(), 1);
                }
            }
        })
    }

    pub fn accept_poll(
        &self,
        shutdown_flag: &AtomicBool,
    ) -> Result<Option<AcceptedConnection>, io::Error> {
        use std::net::Shutdown;
        use std::os::unix::io::AsRawFd;

        loop {
            if shutdown_flag.load(Ordering::Acquire) {
                return Ok(None);
            }
            match self.listener.accept() {
                Ok((stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    if !verify_unix_peer_uid(stream.as_raw_fd()) {
                        let _ = stream.shutdown(Shutdown::Both);
                        continue;
                    }
                    #[cfg(target_os = "linux")]
                    limit_unread_output(stream.as_raw_fd());
                    let shared = Arc::new(stream);
                    let cancel_stream = Arc::clone(&shared);
                    let timeout_stream = Arc::clone(&shared);
                    return Ok(Some(AcceptedConnection {
                        reader: Box::new(SharedUnixStream(Arc::clone(&shared))),
                        writer: Box::new(SharedUnixStream(shared)),
                        cancel: Arc::new(move || {
                            let _ = cancel_stream.shutdown(Shutdown::Both);
                        }),
                        set_read_timeout: Box::new(move |dur| {
                            let _ = timeout_stream.set_read_timeout(dur);
                        }),
                    }));
                }
                Err(ref err) if err.kind() == io::ErrorKind::WouldBlock => {
                    let mut pfds = [
                        libc::pollfd {
                            fd: self.listener.as_raw_fd(),
                            events: libc::POLLIN,
                            revents: 0,
                        },
                        libc::pollfd {
                            fd: self.wake_read_fd,
                            events: libc::POLLIN,
                            revents: 0,
                        },
                    ];
                    // SAFETY: pfds points to 2 valid pollfd entries for the duration of poll(2).
                    let rc =
                        unsafe { libc::poll(pfds.as_mut_ptr(), pfds.len() as libc::nfds_t, -1) };
                    if rc < 0 {
                        let poll_err = io::Error::last_os_error();
                        if poll_err.kind() == io::ErrorKind::Interrupted {
                            continue;
                        }
                        return Err(poll_err);
                    }
                    if (pfds[1].revents & libc::POLLIN) != 0 {
                        let mut drain = [0u8; 64];
                        // SAFETY: wake_read_fd is a valid non-blocking pipe descriptor.
                        unsafe {
                            while libc::read(
                                self.wake_read_fd,
                                drain.as_mut_ptr().cast::<libc::c_void>(),
                                drain.len(),
                            ) > 0
                            {}
                        }
                    }
                }
                Err(ref err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(err) => return Err(err),
            }
        }
    }

    pub fn cleanup(&self) {
        let _ = std::fs::remove_file(&self.socket_path);
    }
}

fn verify_unix_peer_uid(fd: std::os::unix::io::RawFd) -> bool {
    // SAFETY: geteuid() is always safe to call.
    let expected_uid = unsafe { libc::geteuid() };
    #[cfg(any(target_os = "macos", target_os = "freebsd", target_os = "openbsd"))]
    {
        let mut euid: libc::uid_t = 0;
        let mut egid: libc::gid_t = 0;
        // SAFETY: getpeereid writes peer credentials for a valid connected Unix domain socket fd.
        let rc = unsafe { libc::getpeereid(fd, &mut euid, &mut egid) };
        rc == 0 && euid == expected_uid
    }
    #[cfg(target_os = "linux")]
    {
        let mut cred = libc::ucred {
            pid: 0,
            uid: 0,
            gid: 0,
        };
        let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
        // SAFETY: getsockopt(SO_PEERCRED) writes a valid libc::ucred for a Unix domain socket fd.
        let rc = unsafe {
            libc::getsockopt(
                fd,
                libc::SOL_SOCKET,
                libc::SO_PEERCRED,
                (&mut cred as *mut libc::ucred).cast::<libc::c_void>(),
                &mut len,
            )
        };
        rc == 0 && cred.uid == expected_uid
    }
}
