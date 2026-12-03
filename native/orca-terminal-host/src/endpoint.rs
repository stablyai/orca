use crate::protocol::DaemonPidRecord;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use uuid::Uuid;

#[derive(Debug)]
pub enum EndpointError {
    Occupied,
    Io(io::Error),
}

impl From<io::Error> for EndpointError {
    fn from(err: io::Error) -> Self {
        Self::Io(err)
    }
}

#[cfg(unix)]
pub use unix_impl::{DaemonListener, DaemonStream, DaemonStreamCloser, DaemonWriteHalf};
#[cfg(windows)]
pub use win_impl::{DaemonListener, DaemonStream, DaemonStreamCloser, DaemonWriteHalf};

pub fn write_secret_file(path: &Path, contents: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let nonce = &Uuid::new_v4().simple().to_string()[..8];
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("daemon");
    let tmp = path.with_file_name(format!(".{file_name}.tmp.{}.{nonce}", std::process::id()));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let write_res = (|| -> io::Result<()> {
        let mut f = opts.open(&tmp)?;
        f.write_all(contents)?;
        f.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

pub fn write_pid_record(path: &Path, record: &DaemonPidRecord) -> io::Result<()> {
    let bytes = serde_json::to_vec_pretty(record)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
    write_secret_file(path, &bytes)
}

#[cfg(unix)]
mod unix_impl {
    use super::*;
    use std::io::Read;
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::PathBuf;

    pub struct DaemonReadHalf(UnixStream);
    pub struct DaemonWriteHalf(UnixStream);
    pub struct DaemonStreamCloser(UnixStream);

    impl DaemonReadHalf {
        pub fn into_unix_stream(self) -> UnixStream {
            self.0
        }
    }

    impl DaemonStreamCloser {
        pub fn close(&self) {
            let _ = self.0.shutdown(std::net::Shutdown::Both);
        }
    }

    impl DaemonWriteHalf {
        pub fn try_clone_closer(&self) -> io::Result<DaemonStreamCloser> {
            Ok(DaemonStreamCloser(self.0.try_clone()?))
        }

        pub fn set_write_timeout(&self, dur: Option<std::time::Duration>) -> io::Result<()> {
            self.0.set_write_timeout(dur)
        }
    }

    impl Read for DaemonReadHalf {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.0.read(buf)
        }
    }

    impl Write for DaemonWriteHalf {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.write(buf)
        }
        fn flush(&mut self) -> io::Result<()> {
            self.0.flush()
        }
    }

    pub struct DaemonStream(UnixStream);

    impl DaemonStream {
        pub fn into_split(self) -> io::Result<(DaemonReadHalf, DaemonWriteHalf)> {
            let write_clone = self.0.try_clone()?;
            Ok((DaemonReadHalf(self.0), DaemonWriteHalf(write_clone)))
        }
    }

    pub struct DaemonListener {
        listener: UnixListener,
        _canonical: PathBuf,
    }

    impl DaemonListener {
        /// Atomically claims the canonical Unix socket path without racing an active daemon.
        pub fn bind(socket_path: &str) -> Result<Self, EndpointError> {
            let canonical = PathBuf::from(socket_path);
            let parent = canonical.parent().ok_or_else(|| {
                io::Error::new(io::ErrorKind::InvalidInput, "socket path has no parent")
            })?;
            let existed = parent.exists();
            fs::create_dir_all(parent)?;
            // Only tighten permissions on directories we newly created; never chmod shared dirs like /tmp.
            if !existed {
                let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
            }

            let short_id = &Uuid::new_v4().simple().to_string()[..10];
            let private_path = parent.join(format!(".p{short_id}"));
            let listener = UnixListener::bind(&private_path)?;
            let _ = fs::set_permissions(&private_path, fs::Permissions::from_mode(0o600));
            let own_meta = fs::symlink_metadata(&private_path)?;

            for _attempt in 0..3 {
                match fs::hard_link(&private_path, &canonical) {
                    Ok(()) => {
                        let _ = fs::remove_file(&private_path);
                        return Self::verify_ownership(listener, canonical, &own_meta);
                    }
                    Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
                    Err(err) => {
                        let _ = fs::remove_file(&private_path);
                        return Err(EndpointError::Io(err));
                    }
                }

                let Ok(before) = fs::symlink_metadata(&canonical) else {
                    continue;
                };
                match probe_dead_unix_socket(&canonical) {
                    ProbeResult::Alive => {
                        let _ = fs::remove_file(&private_path);
                        return Err(EndpointError::Occupied);
                    }
                    ProbeResult::Error(err) => {
                        let _ = fs::remove_file(&private_path);
                        return Err(EndpointError::Io(err));
                    }
                    ProbeResult::Dead => {}
                }
                let Ok(after) = fs::symlink_metadata(&canonical) else {
                    continue;
                };
                if before.dev() != after.dev() || before.ino() != after.ino() {
                    continue;
                }
                // Re-probe with the same strict error classification to guard against recycled inodes.
                match probe_dead_unix_socket(&canonical) {
                    ProbeResult::Alive => {
                        let _ = fs::remove_file(&private_path);
                        return Err(EndpointError::Occupied);
                    }
                    ProbeResult::Error(err) => {
                        let _ = fs::remove_file(&private_path);
                        return Err(EndpointError::Io(err));
                    }
                    ProbeResult::Dead => {}
                }
                if let Err(rename_err) = fs::rename(&private_path, &canonical) {
                    let _ = fs::remove_file(&private_path);
                    return Err(EndpointError::Io(rename_err));
                }
                return Self::verify_ownership(listener, canonical, &own_meta);
            }

            let _ = fs::remove_file(&private_path);
            Err(EndpointError::Occupied)
        }

        fn verify_ownership(
            listener: UnixListener,
            canonical: PathBuf,
            own_meta: &fs::Metadata,
        ) -> Result<Self, EndpointError> {
            let published = fs::symlink_metadata(&canonical)?;
            if published.dev() != own_meta.dev() || published.ino() != own_meta.ino() {
                return Err(EndpointError::Occupied);
            }
            Ok(Self {
                listener,
                _canonical: canonical,
            })
        }

        pub fn set_nonblocking(&self, nonblocking: bool) -> io::Result<()> {
            self.listener.set_nonblocking(nonblocking)
        }

        /// Waits up to `timeout_ms` for an incoming connection using poll(2) (zero busy-spin).
        #[allow(dead_code)]
        pub fn wait_readable(&self, timeout_ms: i32) -> io::Result<bool> {
            let mut pfd = libc::pollfd {
                fd: self.listener.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            // SAFETY: pfd is a valid 1-element pollfd for the live listener fd.
            let rc = unsafe { libc::poll(&mut pfd, 1, timeout_ms) };
            if rc < 0 {
                let err = io::Error::last_os_error();
                if err.kind() == io::ErrorKind::Interrupted {
                    return Ok(false);
                }
                return Err(err);
            }
            Ok(rc > 0 && (pfd.revents & libc::POLLIN) != 0)
        }

        pub fn accept(&self) -> io::Result<DaemonStream> {
            let (stream, _) = self.listener.accept()?;
            // On macOS/BSD, accepted sockets inherit O_NONBLOCK from the listener.
            stream.set_nonblocking(false)?;
            Ok(DaemonStream(stream))
        }
    }

    enum ProbeResult {
        Alive,
        Dead,
        Error(io::Error),
    }

    fn probe_dead_unix_socket(path: &Path) -> ProbeResult {
        match UnixStream::connect(path) {
            Ok(_) => ProbeResult::Alive,
            Err(err)
                if matches!(
                    err.kind(),
                    io::ErrorKind::ConnectionRefused | io::ErrorKind::NotFound
                ) =>
            {
                ProbeResult::Dead
            }
            Err(err) => ProbeResult::Error(err),
        }
    }
}

#[cfg(windows)]
mod win_impl {
    use super::*;
    use interprocess::local_socket::traits::Listener as _;
    use interprocess::local_socket::{
        GenericFilePath, Listener, ListenerNonblockingMode, ListenerOptions, Stream, ToFsName,
    };
    use std::io::Read;
    use std::sync::Arc;
    use std::thread;
    use std::time::Duration;

    // On Windows, control sockets read+write in lockstep (request -> response), while stream
    // sockets only write after the hello handshake — so ReadFile and WriteFile never overlap.
    pub struct DaemonReadHalf(Arc<Stream>);
    pub struct DaemonWriteHalf(Arc<Stream>);
    pub struct DaemonStreamCloser;

    impl DaemonStreamCloser {
        pub fn close(&self) {}
    }

    impl DaemonWriteHalf {
        pub fn try_clone_closer(&self) -> io::Result<DaemonStreamCloser> {
            Ok(DaemonStreamCloser)
        }

        pub fn set_write_timeout(&self, _dur: Option<std::time::Duration>) -> io::Result<()> {
            Ok(())
        }
    }

    impl Read for DaemonReadHalf {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            (&*self.0).read(buf)
        }
    }

    impl Write for DaemonWriteHalf {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            (&*self.0).write(buf)
        }
        fn flush(&mut self) -> io::Result<()> {
            (&*self.0).flush()
        }
    }

    pub struct DaemonStream(Stream);

    impl DaemonStream {
        pub fn into_split(self) -> io::Result<(DaemonReadHalf, DaemonWriteHalf)> {
            let shared = Arc::new(self.0);
            Ok((DaemonReadHalf(shared.clone()), DaemonWriteHalf(shared)))
        }
    }

    pub struct DaemonListener {
        listener: Listener,
    }

    impl DaemonListener {
        pub fn bind(socket_path: &str) -> Result<Self, EndpointError> {
            let name = socket_path
                .to_fs_name::<GenericFilePath>()
                .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err))?;
            let listener = ListenerOptions::new().name(name).create_sync().map_err(|err| {
                if matches!(
                    err.kind(),
                    io::ErrorKind::AddrInUse
                        | io::ErrorKind::AlreadyExists
                        | io::ErrorKind::PermissionDenied
                ) {
                    EndpointError::Occupied
                } else {
                    EndpointError::Io(err)
                }
            })?;
            Ok(Self { listener })
        }

        pub fn set_nonblocking(&self, nonblocking: bool) -> io::Result<()> {
            let mode = if nonblocking {
                ListenerNonblockingMode::Accept
            } else {
                ListenerNonblockingMode::Neither
            };
            self.listener.set_nonblocking(mode)
        }

        #[allow(dead_code)]
        pub fn wait_readable(&self, timeout_ms: i32) -> io::Result<bool> {
            thread::sleep(Duration::from_millis(timeout_ms.clamp(10, 50) as u64));
            Ok(true)
        }

        pub fn accept(&self) -> io::Result<DaemonStream> {
            let stream = self.listener.accept()?;
            Ok(DaemonStream(stream))
        }
    }
}
