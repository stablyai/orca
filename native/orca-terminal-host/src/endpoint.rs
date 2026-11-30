use crate::protocol::DaemonPidRecord;
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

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
pub use unix_impl::{DaemonListener, DaemonStream};
#[cfg(windows)]
pub use win_impl::{DaemonListener, DaemonStream};

pub fn write_secret_file(path: &Path, contents: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(&tmp)?;
    f.write_all(contents)?;
    f.sync_all()?;
    drop(f);
    fs::rename(&tmp, path)?;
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
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    use std::os::unix::net::{UnixListener, UnixStream};
    use uuid::Uuid;

    pub struct DaemonStream(UnixStream);

    impl DaemonStream {
        pub fn try_clone(&self) -> io::Result<Self> {
            Ok(Self(self.0.try_clone()?))
        }
    }

    impl Read for DaemonStream {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.0.read(buf)
        }
    }

    impl Write for DaemonStream {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.write(buf)
        }
        fn flush(&mut self) -> io::Result<()> {
            self.0.flush()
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
            fs::create_dir_all(parent)?;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));

            let short_id = &Uuid::new_v4().simple().to_string()[..10];
            let private_path = parent.join(format!(".p{short_id}"));
            let listener = UnixListener::bind(&private_path)?;
            let _ = fs::set_permissions(&private_path, fs::Permissions::from_mode(0o600));

            match fs::hard_link(&private_path, &canonical) {
                Ok(()) => {
                    let _ = fs::remove_file(&private_path);
                    return Ok(Self {
                        listener,
                        _canonical: canonical,
                    });
                }
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
                Err(err) => {
                    let _ = fs::remove_file(&private_path);
                    return Err(EndpointError::Io(err));
                }
            }

            let existing_meta = fs::symlink_metadata(&canonical).ok();
            match UnixStream::connect(&canonical) {
                Ok(_) => {
                    let _ = fs::remove_file(&private_path);
                    return Err(EndpointError::Occupied);
                }
                Err(err)
                    if matches!(
                        err.kind(),
                        io::ErrorKind::ConnectionRefused | io::ErrorKind::NotFound
                    ) =>
                {
                    // Confirmed dead socket; verify inode did not change before replacing.
                    if let (Some(before), Ok(after)) =
                        (existing_meta, fs::symlink_metadata(&canonical))
                    {
                        if before.dev() != after.dev() || before.ino() != after.ino() {
                            let _ = fs::remove_file(&private_path);
                            return Err(EndpointError::Occupied);
                        }
                    }
                    if let Err(rename_err) = fs::rename(&private_path, &canonical) {
                        let _ = fs::remove_file(&private_path);
                        return Err(EndpointError::Io(rename_err));
                    }
                }
                Err(err) => {
                    let _ = fs::remove_file(&private_path);
                    return Err(EndpointError::Io(err));
                }
            }

            Ok(Self {
                listener,
                _canonical: canonical,
            })
        }

        pub fn set_nonblocking(&self, nonblocking: bool) -> io::Result<()> {
            self.listener.set_nonblocking(nonblocking)
        }

        pub fn accept(&self) -> io::Result<DaemonStream> {
            let (stream, _) = self.listener.accept()?;
            // On macOS/BSD, accepted sockets inherit O_NONBLOCK from the listener.
            stream.set_nonblocking(false)?;
            Ok(DaemonStream(stream))
        }
    }
}

#[cfg(windows)]
mod win_impl {
    use super::*;
    use interprocess::local_socket::traits::{Listener as _, Stream as _};
    use interprocess::local_socket::{GenericFilePath, Listener, ListenerOptions, Stream, ToFsName};
    use std::sync::{Arc, Mutex};

    pub struct DaemonStream(Arc<Mutex<Stream>>);

    impl DaemonStream {
        pub fn try_clone(&self) -> io::Result<Self> {
            Ok(Self(self.0.clone()))
        }
    }

    impl Read for DaemonStream {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let mut guard = self
                .0
                .lock()
                .map_err(|_| io::Error::new(io::ErrorKind::Other, "stream lock poisoned"))?;
            guard.read(buf)
        }
    }

    impl Write for DaemonStream {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            let mut guard = self
                .0
                .lock()
                .map_err(|_| io::Error::new(io::ErrorKind::Other, "stream lock poisoned"))?;
            guard.write(buf)
        }
        fn flush(&mut self) -> io::Result<()> {
            let mut guard = self
                .0
                .lock()
                .map_err(|_| io::Error::new(io::ErrorKind::Other, "stream lock poisoned"))?;
            guard.flush()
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
                    io::ErrorKind::AddrInUse | io::ErrorKind::AlreadyExists
                ) {
                    EndpointError::Occupied
                } else {
                    EndpointError::Io(err)
                }
            })?;
            Ok(Self { listener })
        }

        pub fn set_nonblocking(&self, nonblocking: bool) -> io::Result<()> {
            use interprocess::local_socket::ListenerNonblockingMode;
            let mode = if nonblocking {
                ListenerNonblockingMode::Accept
            } else {
                ListenerNonblockingMode::Neither
            };
            self.listener.set_nonblocking(mode)
        }

        pub fn accept(&self) -> io::Result<DaemonStream> {
            let stream = self.listener.accept()?;
            Ok(DaemonStream(Arc::new(Mutex::new(stream))))
        }
    }
}
