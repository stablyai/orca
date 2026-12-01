use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(unix)]
use std::io;

#[cfg_attr(not(unix), allow(dead_code))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoverAgentOwner {
    pub claim: Value,
    pub surface: Value,
    pub generation: String,
    pub pty_id: String,
}

#[cfg_attr(not(unix), allow(dead_code))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoverSessionMeta {
    pub session_id: String,
    pub incarnation_id: String,
    pub pid: Option<u32>,
    #[serde(default)]
    pub pid_start_identity: Option<u64>,
    pub cols: u16,
    pub rows: u16,
    pub created_at: u64,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub launch_agent: Option<String>,
    #[serde(default)]
    pub pane_key: Option<String>,
    #[serde(default)]
    pub launch_note: Option<Value>,
    #[serde(default)]
    pub snapshot_ansi: String,
    #[serde(default)]
    pub scrollback_ansi: String,
    #[serde(default)]
    pub rehydrate_sequences: String,
    #[serde(default)]
    pub utf8_carry: Vec<u8>,
    #[serde(default)]
    pub output_sequence: u64,
    #[serde(default)]
    pub agent_owners: Vec<HandoverAgentOwner>,
    /// A program session stays one across handover, so its exit still carries its final screen.
    #[serde(default)]
    pub program_session: bool,
}

#[cfg(unix)]
mod unix_handover {
    use super::*;
    use crate::framing::{read_bounded_line, write_ndjson_line, MAX_FRAME_BYTES, MAX_HELLO_LINE_BYTES};
    use crate::protocol::{HelloMessage, PROTOCOL_VERSION};
    use portable_pty::ChildKiller;
    use std::io::{BufReader, Read, Write};
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
    use std::os::unix::net::UnixStream;

    #[repr(C, align(8))]
    struct CmsgBuf([u8; 64]);

    #[derive(Debug, Clone)]
    pub struct AdoptedChildKiller {
        pub pid: Option<u32>,
        pub start_identity: Option<u64>,
    }

    impl ChildKiller for AdoptedChildKiller {
        fn kill(&mut self) -> io::Result<()> {
            let Some(pid) = self.pid.filter(|&p| p > 0 && p <= i32::MAX as u32) else {
                return Ok(());
            };
            let Some(expected_start) = self.start_identity else {
                return Ok(());
            };
            // Verify kernel start-time identity before signaling so a recycled PID is never killed.
            if crate::process_inspect::process_start_identity(pid) != Some(expected_start) {
                return Ok(());
            }
            // SAFETY: pid and start_identity were verified to match the adopted PTY root process.
            unsafe {
                libc::kill(-(pid as libc::pid_t), libc::SIGKILL);
                libc::kill(pid as libc::pid_t, libc::SIGKILL);
            }
            Ok(())
        }

        fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
            Box::new(self.clone())
        }
    }

    /// Sends a 1-byte marker (`1`) with `fd` attached via SCM_RIGHTS, followed by length-prefixed JSON.
    pub fn send_session_fd(
        stream: &mut UnixStream,
        fd: RawFd,
        meta: &HandoverSessionMeta,
    ) -> io::Result<()> {
        let json_bytes = serde_json::to_vec(meta)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        if json_bytes.len() > MAX_FRAME_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "handover metadata exceeds max frame size",
            ));
        }

        let mut marker = [1u8; 1];
        let mut iov = libc::iovec {
            iov_base: marker.as_mut_ptr().cast(),
            iov_len: 1,
        };
        let mut cmsg_buf = CmsgBuf([0u8; 64]);
        // SAFETY: CMSG_SPACE is a pure size calculation for a single RawFd.
        let space = unsafe { libc::CMSG_SPACE(std::mem::size_of::<RawFd>() as u32) as usize };
        assert!(space <= cmsg_buf.0.len());

        // SAFETY: libc::msghdr is a plain C struct valid when zero-initialized.
        let mut msg: libc::msghdr = unsafe { std::mem::zeroed() };
        msg.msg_iov = &mut iov;
        msg.msg_iovlen = 1;
        msg.msg_control = cmsg_buf.0.as_mut_ptr().cast();
        msg.msg_controllen = space as _;

        // SAFETY: msg_control points to an aligned 64-byte buffer >= CMSG_SPACE(sizeof(RawFd)).
        unsafe {
            let cmsg = libc::CMSG_FIRSTHDR(&msg);
            if cmsg.is_null() {
                return Err(io::Error::other("CMSG_FIRSTHDR returned null"));
            }
            (*cmsg).cmsg_level = libc::SOL_SOCKET;
            (*cmsg).cmsg_type = libc::SCM_RIGHTS;
            (*cmsg).cmsg_len = libc::CMSG_LEN(std::mem::size_of::<RawFd>() as u32) as _;
            std::ptr::copy_nonoverlapping(
                &fd as *const RawFd as *const u8,
                libc::CMSG_DATA(cmsg),
                std::mem::size_of::<RawFd>(),
            );
        }

        loop {
            // SAFETY: stream is a connected UnixStream and msg is properly initialized.
            let rc = unsafe { libc::sendmsg(stream.as_raw_fd(), &msg, 0) };
            if rc < 0 {
                let err = io::Error::last_os_error();
                if err.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(err);
            }
            break;
        }

        let len_hdr = (json_bytes.len() as u32).to_be_bytes();
        stream.write_all(&len_hdr)?;
        stream.write_all(&json_bytes)?;
        stream.flush()
    }

    /// Sends the 0-FD end-of-handover sentinel byte (`0`).
    pub fn send_handover_done(stream: &mut UnixStream) -> io::Result<()> {
        stream.write_all(&[0u8])?;
        stream.flush()
    }

    /// Receives one `(OwnedFd, HandoverSessionMeta)` pair, or `Ok(None)` on end-of-handover (`0` or EOF).
    pub fn recv_session_fd(
        stream: &mut UnixStream,
    ) -> io::Result<Option<(OwnedFd, HandoverSessionMeta)>> {
        let mut marker = [0u8; 1];
        let mut iov = libc::iovec {
            iov_base: marker.as_mut_ptr().cast(),
            iov_len: 1,
        };
        let mut cmsg_buf = CmsgBuf([0u8; 64]);
        // SAFETY: libc::msghdr is a plain C struct valid when zero-initialized.
        let mut msg: libc::msghdr = unsafe { std::mem::zeroed() };
        msg.msg_iov = &mut iov;
        msg.msg_iovlen = 1;
        msg.msg_control = cmsg_buf.0.as_mut_ptr().cast();
        msg.msg_controllen = cmsg_buf.0.len() as _;

        let n = loop {
            // SAFETY: stream is a connected UnixStream and buffers are valid.
            let rc = unsafe { libc::recvmsg(stream.as_raw_fd(), &mut msg, 0) };
            if rc < 0 {
                let err = io::Error::last_os_error();
                if err.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(err);
            }
            break rc;
        };
        if n == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "handover sender disconnected before done marker",
            ));
        }
        if marker[0] == 0 {
            return Ok(None);
        }
        if marker[0] != 1 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("unexpected handover marker byte: {}", marker[0]),
            ));
        }

        let mut received_fd: Option<RawFd> = None;
        // SAFETY: walking cmsg headers populated by recvmsg within cmsg_buf.
        unsafe {
            let mut cmsg = libc::CMSG_FIRSTHDR(&msg);
            while !cmsg.is_null() {
                if (*cmsg).cmsg_level == libc::SOL_SOCKET && (*cmsg).cmsg_type == libc::SCM_RIGHTS {
                    let mut fd: RawFd = -1;
                    std::ptr::copy_nonoverlapping(
                        libc::CMSG_DATA(cmsg),
                        &mut fd as *mut RawFd as *mut u8,
                        std::mem::size_of::<RawFd>(),
                    );
                    if fd >= 0 {
                        libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
                        received_fd = Some(fd);
                        break;
                    }
                }
                cmsg = libc::CMSG_NXTHDR(&msg, cmsg);
            }
        }
        let raw_fd = received_fd.ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                "handover message missing SCM_RIGHTS fd",
            )
        })?;
        // SAFETY: raw_fd was newly installed into our FD table by recvmsg with FD_CLOEXEC set.
        let owned_fd = unsafe { OwnedFd::from_raw_fd(raw_fd) };

        let mut len_buf = [0u8; 4];
        stream.read_exact(&mut len_buf)?;
        let len = u32::from_be_bytes(len_buf) as usize;
        if len > MAX_FRAME_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "handover metadata exceeds max frame size",
            ));
        }
        let mut json_buf = vec![0u8; len];
        stream.read_exact(&mut json_buf)?;
        let meta: HandoverSessionMeta = serde_json::from_slice(&json_buf)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        Ok(Some((owned_fd, meta)))
    }

    /// Connects to a target `orca-terminal-host` Unix socket as `role: "handover"`,
    /// sends every `(RawFd, HandoverSessionMeta)`, and verifies the target acknowledged all of them.
    pub fn push_sessions_to_target(
        target_socket: &str,
        target_token: &str,
        items: &[(RawFd, HandoverSessionMeta)],
    ) -> Result<usize, String> {
        let mut stream = UnixStream::connect(target_socket)
            .map_err(|e| format!("connect handover target failed: {e}"))?;
        let io_timeout = std::time::Duration::from_secs(10);
        let _ = stream.set_read_timeout(Some(io_timeout));
        let _ = stream.set_write_timeout(Some(io_timeout));
        let hello = serde_json::json!({
            "type": "hello",
            "version": PROTOCOL_VERSION,
            "token": target_token,
            "clientId": format!("handover-{}", std::process::id()),
            "role": "handover"
        });
        write_ndjson_line(&mut stream, &hello)
            .map_err(|e| format!("write handover hello failed: {e}"))?;

        let read_clone = stream
            .try_clone()
            .map_err(|e| format!("clone handover stream failed: {e}"))?;
        let mut reader = BufReader::new(read_clone);
        let mut line_buf = Vec::new();
        let reply_line = read_bounded_line(&mut reader, &mut line_buf, MAX_HELLO_LINE_BYTES)
            .map_err(|e| format!("read handover hello reply failed: {e}"))?
            .ok_or_else(|| "handover target closed before hello reply".to_string())?;
        let reply: Value = serde_json::from_str(reply_line.trim())
            .map_err(|e| format!("invalid handover hello reply: {e}"))?;
        if reply["ok"] != Value::Bool(true) {
            return Err(format!(
                "handover target rejected hello: {}",
                reply["error"].as_str().unwrap_or("unknown")
            ));
        }

        let mut sent = 0usize;
        for (fd, meta) in items {
            send_session_fd(&mut stream, *fd, meta)
                .map_err(|e| format!("send_session_fd({}) failed: {e}", meta.session_id))?;
            let ack_line = read_bounded_line(&mut reader, &mut line_buf, MAX_HELLO_LINE_BYTES)
                .map_err(|e| format!("read handover ack failed: {e}"))?
                .ok_or_else(|| "handover target closed before session ack".to_string())?;
            let ack: Value = serde_json::from_str(ack_line.trim())
                .map_err(|e| format!("invalid handover ack: {e}"))?;
            if ack["ok"] != Value::Bool(true) {
                return Err(format!(
                    "handover target rejected session {}: {}",
                    meta.session_id,
                    ack["error"].as_str().unwrap_or("unknown")
                ));
            }
            sent += 1;
        }
        send_handover_done(&mut stream)
            .map_err(|e| format!("send_handover_done failed: {e}"))?;
        let done_line = read_bounded_line(&mut reader, &mut line_buf, MAX_HELLO_LINE_BYTES)
            .map_err(|e| format!("read handover summary failed: {e}"))?
            .ok_or_else(|| "handover target closed before summary".to_string())?;
        let done: Value = serde_json::from_str(done_line.trim())
            .map_err(|e| format!("invalid handover summary: {e}"))?;
        if done["ok"] != Value::Bool(true) {
            return Err(format!("handover finalization failed: {done}"));
        }
        let _ = std::mem::size_of::<HelloMessage>();
        Ok(sent)
    }
}

#[cfg(unix)]
pub use unix_handover::{push_sessions_to_target, recv_session_fd, AdoptedChildKiller};
