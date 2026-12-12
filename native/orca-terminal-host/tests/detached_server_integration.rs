#![cfg(unix)]

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{BufReader, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

const KIND_CMD_JSON: u8 = 0x01;
const KIND_CMD_WRITE: u8 = 0x02;
const KIND_EVT_JSON: u8 = 0x81;
const KIND_EVT_DATA: u8 = 0x82;

enum Incoming {
    Json(Value),
    Data { pty_id: u32, bytes: Vec<u8> },
    Eof,
}

fn write_frame(stream: &mut UnixStream, kind: u8, payload: &[u8]) {
    let mut header = [0u8; 5];
    header[..4].copy_from_slice(&(payload.len() as u32).to_be_bytes());
    header[4] = kind;
    stream.write_all(&header).expect("write frame header");
    stream.write_all(payload).expect("write frame payload");
    stream.flush().expect("flush frame");
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

struct Connection {
    stream: UnixStream,
    rx: Receiver<Incoming>,
    next_id: u64,
    output: HashMap<u32, Vec<u8>>,
    events: Vec<Value>,
}

impl Connection {
    fn send_cmd_async(&mut self, mut cmd: Value) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        cmd.as_object_mut()
            .expect("command object")
            .insert("id".to_string(), json!(id));
        write_frame(
            &mut self.stream,
            KIND_CMD_JSON,
            &serde_json::to_vec(&cmd).expect("encode command"),
        );
        id
    }

    fn record(&mut self, message: Incoming) {
        match message {
            Incoming::Json(value) => self.events.push(value),
            Incoming::Data { pty_id, bytes } => {
                self.output
                    .entry(pty_id)
                    .or_default()
                    .extend_from_slice(&bytes);
            }
            Incoming::Eof => {}
        }
    }

    fn wait_for_reply(&mut self, id: u64, timeout: Duration) -> Value {
        let deadline = Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(
                !remaining.is_zero(),
                "timed out waiting for reply {id}; events={:?}",
                self.events
            );
            match self.rx.recv_timeout(remaining) {
                Ok(Incoming::Json(value))
                    if value.get("id").and_then(Value::as_u64) == Some(id) =>
                {
                    return value;
                }
                Ok(message) => self.record(message),
                Err(RecvTimeoutError::Timeout) => {
                    panic!("timed out waiting for reply {id}; events={:?}", self.events)
                }
                Err(RecvTimeoutError::Disconnected) => {
                    panic!("connection closed while waiting for reply {id}")
                }
            }
        }
    }

    fn call(&mut self, cmd: Value, timeout: Duration) -> Value {
        let id = self.send_cmd_async(cmd);
        let reply = self.wait_for_reply(id, timeout);
        assert_eq!(reply["ok"], true, "command failed: {reply}");
        reply
    }

    fn write_pty(&mut self, pty_id: u32, data: &[u8]) {
        let mut payload = Vec::with_capacity(4 + data.len());
        payload.extend_from_slice(&pty_id.to_be_bytes());
        payload.extend_from_slice(data);
        write_frame(&mut self.stream, KIND_CMD_WRITE, &payload);
    }

    fn wait_for_output(&mut self, pty_id: u32, needle: &str, timeout: Duration) -> String {
        let deadline = Instant::now() + timeout;
        loop {
            let current =
                String::from_utf8_lossy(self.output.get(&pty_id).map(Vec::as_slice).unwrap_or(&[]))
                    .into_owned();
            if current.contains(needle) {
                return current;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(
                !remaining.is_zero(),
                "timed out waiting for {needle:?} in pty {pty_id}; got:\n{current}"
            );
            match self.rx.recv_timeout(remaining) {
                Ok(message) => self.record(message),
                Err(RecvTimeoutError::Timeout) => {
                    panic!("timed out waiting for {needle:?} in pty {pty_id}; got:\n{current}")
                }
                Err(RecvTimeoutError::Disconnected) => {
                    panic!("connection closed waiting for {needle:?} in pty {pty_id}")
                }
            }
        }
    }

    fn wait_for_output_and_exit(&mut self, pty_id: u32, timeout: Duration) -> (Vec<u8>, Value) {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(exit) = self
                .events
                .iter()
                .find(|event| event["event"] == "exit" && event["ptyId"] == pty_id)
                .cloned()
            {
                return (self.output.get(&pty_id).cloned().unwrap_or_default(), exit);
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(
                !remaining.is_zero(),
                "timed out waiting for pty {pty_id} exit; events={:?}",
                self.events
            );
            match self.rx.recv_timeout(remaining) {
                Ok(message) => self.record(message),
                Err(RecvTimeoutError::Timeout) => {
                    panic!(
                        "timed out waiting for pty {pty_id} exit; events={:?}",
                        self.events
                    )
                }
                Err(RecvTimeoutError::Disconnected) => {
                    panic!("connection closed waiting for pty {pty_id} exit")
                }
            }
        }
    }

    fn exit_event_count(&self, pty_id: u32) -> usize {
        self.events
            .iter()
            .filter(|event| event["event"] == "exit" && event["ptyId"] == pty_id)
            .count()
    }

    fn wait_for_eof(&mut self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return false;
            }
            match self.rx.recv_timeout(remaining) {
                Ok(Incoming::Eof) | Err(RecvTimeoutError::Disconnected) => return true,
                Ok(message) => self.record(message),
                Err(RecvTimeoutError::Timeout) => return false,
            }
        }
    }
}

struct ServerHarness {
    child: Child,
    dir: PathBuf,
    socket: PathBuf,
    pid_path: PathBuf,
    token: String,
}

impl ServerHarness {
    fn start() -> Self {
        static NEXT_DIR: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "orca-th-server-{}-{}",
            std::process::id(),
            NEXT_DIR.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create test directory");

        let socket = dir.join("host.sock");
        let pid_path = dir.join("host.pid");
        let token_path = dir.join("token");
        let token = "orca-test-token-0123456789abcdef".to_string();
        fs::write(&token_path, &token).expect("write token file");
        fs::set_permissions(&token_path, fs::Permissions::from_mode(0o600))
            .expect("restrict token file");

        let child = Command::new(env!("CARGO_BIN_EXE_orca-terminal-host"))
            .arg("--listen")
            .arg(&socket)
            .arg("--token-file")
            .arg(&token_path)
            .arg("--pid-file")
            .arg(&pid_path)
            .arg("--idle-timeout-ms")
            .arg("60000")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("spawn detached orca-terminal-host");

        // The host binds the socket before publishing the pid file; wait for both.
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let socket_ready = UnixStream::connect(&socket).is_ok();
            if socket_ready && pid_path.exists() {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "detached host never became ready: socket={socket_ready} pid_file={}",
                pid_path.exists()
            );
            std::thread::sleep(Duration::from_millis(20));
        }

        Self {
            child,
            dir,
            socket,
            pid_path,
            token,
        }
    }

    fn connect(&self, token: &str, claim: bool, start_buffered: bool) -> (Connection, Value) {
        let stream = UnixStream::connect(&self.socket).expect("connect to detached host");
        let write_stream = stream.try_clone().expect("clone socket");
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stream);
            loop {
                let mut header = [0u8; 5];
                if reader.read_exact(&mut header).is_err() {
                    let _ = tx.send(Incoming::Eof);
                    return;
                }
                let len = u32::from_be_bytes([header[0], header[1], header[2], header[3]]) as usize;
                let kind = header[4];
                let mut payload = vec![0u8; len];
                if reader.read_exact(&mut payload).is_err() {
                    let _ = tx.send(Incoming::Eof);
                    return;
                }
                let message = match kind {
                    KIND_EVT_JSON => serde_json::from_slice::<Value>(&payload)
                        .ok()
                        .map(Incoming::Json),
                    KIND_EVT_DATA if payload.len() >= 8 => Some(Incoming::Data {
                        pty_id: u32::from_be_bytes([
                            payload[0], payload[1], payload[2], payload[3],
                        ]),
                        bytes: payload[8..].to_vec(),
                    }),
                    _ => None,
                };
                if let Some(message) = message {
                    if tx.send(message).is_err() {
                        return;
                    }
                }
            }
        });

        let mut connection = Connection {
            stream: write_stream,
            rx,
            next_id: 1,
            output: HashMap::new(),
            events: Vec::new(),
        };
        let hello_id = connection.send_cmd_async(json!({
            "op": "hello",
            "token": token,
            "claimController": claim,
            "startBuffered": start_buffered
        }));
        let hello = connection.wait_for_reply(hello_id, Duration::from_secs(5));
        (connection, hello)
    }

    fn wait_for_exit(&mut self, timeout: Duration) -> std::process::ExitStatus {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(status) = self.child.try_wait().expect("poll detached host") {
                return status;
            }
            assert!(
                Instant::now() < deadline,
                "detached host did not exit after shutdown"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn wait_for_pid_exit(pid: i32, timeout: Duration) {
        let deadline = Instant::now() + timeout;
        loop {
            // SAFETY: kill(pid, 0) only checks whether the process still exists.
            if unsafe { libc::kill(pid, 0) } != 0 {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "pty child {pid} stayed alive after the command finished"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for ServerHarness {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn rejects_bad_tokens_and_fences_controller_claims() {
    let mut server = ServerHarness::start();

    let (bad, bad_hello) = server.connect("wrong-token-0000000000", false, false);
    assert_eq!(bad_hello["ok"], false, "bad hello={bad_hello}");
    assert_eq!(bad_hello["error"], "unauthorized");
    drop(bad);

    let (mut first, first_hello) = server.connect(&server.token, true, false);
    assert_eq!(first_hello["ok"], true, "first hello={first_hello}");
    let first_epoch = first_hello["payload"]["controllerEpoch"]
        .as_u64()
        .expect("controller epoch");
    assert_eq!(first_epoch, 1);

    let (second, second_hello) = server.connect(&server.token, false, false);
    assert_eq!(second_hello["ok"], false, "second hello={second_hello}");
    assert_eq!(second_hello["error"], "controller_already_connected");
    drop(second);

    let (mut replacement, replacement_hello) = server.connect(&server.token, true, false);
    assert_eq!(replacement_hello["ok"], true, "{replacement_hello}");
    let replacement_epoch = replacement_hello["payload"]["controllerEpoch"]
        .as_u64()
        .expect("controller epoch");
    assert!(replacement_epoch > first_epoch);
    assert!(
        first.wait_for_eof(Duration::from_secs(5)),
        "evicted controller stayed connected"
    );

    let shutdown = replacement.call(json!({ "op": "shutdown" }), Duration::from_secs(5));
    assert_eq!(shutdown["ok"], true);
    assert!(server.wait_for_exit(Duration::from_secs(5)).success());
}

#[test]
fn handover_keeps_a_live_pty_and_accepts_input_from_the_new_controller() {
    let mut server = ServerHarness::start();
    let (mut first, hello) = server.connect(&server.token, true, false);
    assert_eq!(hello["ok"], true, "hello={hello}");
    first.call(json!({ "op": "resumeStream" }), Duration::from_secs(5));

    let spawned = first.call(
        json!({
            "op": "spawn",
            "ptyId": 1,
            "file": "/bin/sh",
            "args": ["-i"],
            "env": [
                ["PATH", "/usr/bin:/bin"],
                ["TERM", "xterm-256color"],
                ["PS1", "PROMPT> "]
            ],
            "cols": 80,
            "rows": 24
        }),
        Duration::from_secs(5),
    );
    assert_eq!(spawned["ok"], true, "spawn={spawned}");
    first.wait_for_output(1, "PROMPT>", Duration::from_secs(5));

    let prepared = first.call(json!({ "op": "prepareHandover" }), Duration::from_secs(5));
    assert_eq!(prepared["payload"]["buffering"], true);
    let detached = first.call(json!({ "op": "detach" }), Duration::from_secs(5));
    assert_eq!(detached["payload"]["detached"], true);
    drop(first);

    let (mut second, hello) = server.connect(&server.token, true, true);
    assert_eq!(hello["ok"], true, "hello={hello}");
    let sessions = hello["payload"]["sessions"]
        .as_array()
        .expect("sessions snapshot");
    assert_eq!(sessions.len(), 1, "sessions={sessions:?}");
    assert_eq!(sessions[0]["ptyId"], 1);
    assert_eq!(sessions[0]["isAlive"], true);

    let resumed = second.call(json!({ "op": "resumeStream" }), Duration::from_secs(5));
    assert_eq!(resumed["payload"]["resumed"], true);
    assert_eq!(resumed["payload"]["droppedBytesByPty"], json!({}));

    second.write_pty(1, b"echo AFTER_HANDOVER\n");
    second.wait_for_output(1, "AFTER_HANDOVER", Duration::from_secs(5));

    let disposed = second.call(
        json!({ "op": "dispose", "ptyId": 1 }),
        Duration::from_secs(5),
    );
    assert_eq!(disposed["ok"], true);
    let shutdown = second.call(json!({ "op": "shutdown" }), Duration::from_secs(5));
    assert_eq!(shutdown["ok"], true);
    assert!(server.wait_for_exit(Duration::from_secs(5)).success());
}

#[test]
fn handover_preserves_output_and_exit_while_no_controller_is_attached() {
    let mut server = ServerHarness::start();
    let (mut first, hello) = server.connect(&server.token, true, false);
    assert_eq!(hello["ok"], true, "hello={hello}");

    // Hold the command until the controller is gone, so output and exit land in the replay buffer.
    let release = server.dir.join("release-command");
    let script = format!(
        "while [ ! -f {} ]; do sleep 0.05; done; printf HANDOVER_DATA; exit 7",
        shell_quote(&release.display().to_string())
    );
    let spawned = first.call(
        json!({
            "op": "spawn",
            "ptyId": 1,
            "file": "/bin/sh",
            "args": ["-c", script],
            "cols": 80,
            "rows": 24
        }),
        Duration::from_secs(5),
    );
    assert_eq!(spawned["ok"], true, "spawn={spawned}");
    let pid = spawned["payload"]["pid"].as_i64().expect("child pid") as i32;

    let prepared = first.call(json!({ "op": "prepareHandover" }), Duration::from_secs(5));
    assert_eq!(prepared["payload"]["buffering"], true);
    let detached = first.call(json!({ "op": "detach" }), Duration::from_secs(5));
    assert_eq!(detached["payload"]["detached"], true);
    drop(first);

    fs::write(&release, b"go").expect("release the command");
    ServerHarness::wait_for_pid_exit(pid, Duration::from_secs(5));

    let (mut second, hello) = server.connect(&server.token, true, true);
    assert_eq!(hello["ok"], true, "hello={hello}");
    let resumed = second.call(json!({ "op": "resumeStream" }), Duration::from_secs(5));
    assert_eq!(resumed["payload"]["resumed"], true);

    let (output, exit) = second.wait_for_output_and_exit(1, Duration::from_secs(10));
    assert_eq!(String::from_utf8_lossy(&output), "HANDOVER_DATA");
    assert_eq!(exit["exitCode"], 7);
    assert_eq!(exit["signal"], Value::Null);

    let shutdown = second.call(json!({ "op": "shutdown" }), Duration::from_secs(5));
    assert_eq!(shutdown["ok"], true);
    assert!(server.wait_for_exit(Duration::from_secs(5)).success());
    assert!(
        second.wait_for_eof(Duration::from_secs(5)),
        "controller connection stayed open after shutdown"
    );
    assert_eq!(second.exit_event_count(1), 1);
}

#[test]
fn detached_host_cleans_up_its_socket_and_pid_file_on_shutdown() {
    let mut server = ServerHarness::start();
    let pid_path = server.pid_path.clone();
    assert!(pid_path.exists(), "pid file was not published");

    let (mut controller, hello) = server.connect(&server.token, true, false);
    assert_eq!(hello["ok"], true, "hello={hello}");
    let shutdown = controller.call(json!({ "op": "shutdown" }), Duration::from_secs(5));
    assert_eq!(shutdown["ok"], true);
    assert!(server.wait_for_exit(Duration::from_secs(5)).success());

    assert!(!server.socket.exists(), "socket file survived shutdown");
    assert!(!pid_path.exists(), "pid file survived shutdown");
}
