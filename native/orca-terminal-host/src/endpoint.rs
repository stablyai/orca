use crate::protocol::DaemonPidRecord;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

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
pub use unix_impl::{DaemonListener, DaemonStream, DaemonWriteHalf};
#[cfg(windows)]
pub use win_impl::{DaemonListener, DaemonStream, DaemonWriteHalf};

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
    use std::io::Read;
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::PathBuf;
    use uuid::Uuid;

    pub struct DaemonReadHalf(UnixStream);
    pub struct DaemonWriteHalf(UnixStream);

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
            fs::create_dir_all(parent)?;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));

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
                    // Disappeared between hard_link and stat; retry hard_link.
                    continue;
                };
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
                        let Ok(after) = fs::symlink_metadata(&canonical) else {
                            continue;
                        };
                        if before.dev() != after.dev() || before.ino() != after.ino() {
                            // Another daemon replaced the socket while we probed; re-probe.
                            continue;
                        }
                        // Re-probe once after inode continuity check to guard against recycled inodes.
                        if UnixStream::connect(&canonical).is_ok() {
                            let _ = fs::remove_file(&private_path);
                            return Err(EndpointError::Occupied);
                        }
                        if let Err(rename_err) = fs::rename(&private_path, &canonical) {
                            let _ = fs::remove_file(&private_path);
                            return Err(EndpointError::Io(rename_err));
                        }
                        return Self::verify_ownership(listener, canonical, &own_meta);
                    }
                    Err(err) => {
                        let _ = fs::remove_file(&private_path);
                        return Err(EndpointError::Io(err));
                    }
                }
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
    use interprocess::local_socket::traits::Listener as _;
    use interprocess::local_socket::{
        GenericFilePath, Listener, ListenerNonblockingMode, ListenerOptions, Stream, ToFsName,
    };
    use std::io::Read;
    use std::sync::Arc;

    // interprocess::local_socket::Stream implements Read/Write on &Stream safely and concurrently.
    pub struct DaemonReadHalf(Arc<Stream>);
    pub struct DaemonWriteHalf(Arc<Stream>);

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
            let mode = if nonblocking {
                ListenerNonblockingMode::Accept
            } else {
                ListenerNonblockingMode::Neither
            };
            self.listener.set_nonblocking(mode)
        }

        pub fn accept(&self) -> io::Result<DaemonStream> {
            let stream = self.listener.accept()?;
            Ok(DaemonStream(stream))
        }
    }
}
