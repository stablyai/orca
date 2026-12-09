use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

const KIND_CMD_JSON: u8 = 0x01;
const KIND_CMD_WRITE: u8 = 0x02;
#[cfg(unix)]
const KIND_CMD_FENCED_WRITE: u8 = 0x03;
const KIND_EVT_JSON: u8 = 0x81;
const KIND_EVT_DATA: u8 = 0x82;

enum Incoming {
    Json(Value),
    Data {
        pty_id: u32,
        fg_pgid: i32,
        bytes: Vec<u8>,
    },
    Eof,
}

struct HostHarness {
    child: Child,
    stdin: Option<ChildStdin>,
    rx: Receiver<Incoming>,
    next_id: u64,
    output: HashMap<u32, Vec<u8>>,
    last_fg_pgid: HashMap<u32, i32>,
    exits: HashMap<u32, (u32, Option<u32>)>,
}

impl HostHarness {
    fn start() -> Self {
        Self::start_with(|_| {})
    }

    fn start_with(configure: impl FnOnce(&mut Command)) -> Self {
        let bin = env!("CARGO_BIN_EXE_orca-terminal-host");
        let mut command = Command::new(bin);
        command
            .arg("--pty-bridge")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        configure(&mut command);
        let mut child = command.spawn().expect("spawn orca-terminal-host");
        let stdin = child.stdin.take().expect("stdin");
        let stdout = child.stdout.take().expect("stdout");
        let (tx, rx) = mpsc::channel();

        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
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
                match kind {
                    KIND_EVT_JSON => {
                        if let Ok(val) = serde_json::from_slice::<Value>(&payload) {
                            let _ = tx.send(Incoming::Json(val));
                        }
                    }
                    KIND_EVT_DATA if payload.len() >= 8 => {
                        let pty_id =
                            u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
                        let fg_pgid =
                            i32::from_be_bytes([payload[4], payload[5], payload[6], payload[7]]);
                        let _ = tx.send(Incoming::Data {
                            pty_id,
                            fg_pgid,
                            bytes: payload[8..].to_vec(),
                        });
                    }
                    _ => {}
                }
            }
        });

        Self {
            child,
            stdin: Some(stdin),
            rx,
            next_id: 1,
            output: HashMap::new(),
            last_fg_pgid: HashMap::new(),
            exits: HashMap::new(),
        }
    }

    fn send_frame(&mut self, kind: u8, payload: &[u8]) {
        let stdin = self.stdin.as_mut().expect("stdin open");
        let len = (payload.len() as u32).to_be_bytes();
        let mut header = [0u8; 5];
        header[..4].copy_from_slice(&len);
        header[4] = kind;
        stdin.write_all(&header).expect("write header");
        stdin.write_all(payload).expect("write payload");
        stdin.flush().expect("flush");
    }

    fn send_cmd_async(&mut self, mut cmd: Value) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        cmd.as_object_mut()
            .expect("cmd object")
            .insert("id".to_string(), json!(id));
        let bytes = serde_json::to_vec(&cmd).expect("encode cmd");
        self.send_frame(KIND_CMD_JSON, &bytes);
        id
    }

    fn wait_for_replies(&mut self, expected_ids: &[u64], timeout: Duration) -> HashMap<u64, Value> {
        let mut replies = HashMap::with_capacity(expected_ids.len());
        let deadline = Instant::now() + timeout;
        while replies.len() < expected_ids.len() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(
                !remaining.is_zero(),
                "timed out waiting for replies; received {}/{} replies",
                replies.len(),
                expected_ids.len()
            );
            let msg = self.rx.recv_timeout(remaining).expect("recv reply");
            match msg {
                Incoming::Json(val) => {
                    if let Some(id) = val.get("id").and_then(|v| v.as_u64()) {
                        if expected_ids.contains(&id) {
                            replies.insert(id, val);
                            continue;
                        }
                    }
                    self.record(Incoming::Json(val));
                }
                other => self.record(other),
            }
        }
        replies
    }

    fn call(&mut self, cmd: Value) -> Value {
        let id = self.send_cmd_async(cmd);
        self.wait_for_replies(&[id], Duration::from_secs(10))
            .remove(&id)
            .expect("reply present")
    }

    fn write_pty(&mut self, pty_id: u32, data: &[u8]) {
        let mut payload = Vec::with_capacity(4 + data.len());
        payload.extend_from_slice(&pty_id.to_be_bytes());
        payload.extend_from_slice(data);
        self.send_frame(KIND_CMD_WRITE, &payload);
    }

    #[cfg(unix)]
    fn fenced_write_pty(&mut self, pty_id: u32, expected_fg_pgid: i32, data: &[u8]) {
        let mut payload = Vec::with_capacity(8 + data.len());
        payload.extend_from_slice(&pty_id.to_be_bytes());
        payload.extend_from_slice(&expected_fg_pgid.to_be_bytes());
        payload.extend_from_slice(data);
        self.send_frame(KIND_CMD_FENCED_WRITE, &payload);
    }

    fn record(&mut self, msg: Incoming) {
        match msg {
            Incoming::Data {
                pty_id,
                fg_pgid,
                bytes,
            } => {
                self.output
                    .entry(pty_id)
                    .or_default()
                    .extend_from_slice(&bytes);
                if fg_pgid > 0 {
                    self.last_fg_pgid.insert(pty_id, fg_pgid);
                }
            }
            Incoming::Json(val) => {
                if val.get("event").and_then(|v| v.as_str()) == Some("exit") {
                    let pty_id = val["ptyId"].as_u64().unwrap() as u32;
                    let code = val["exitCode"].as_u64().unwrap() as u32;
                    let sig = val.get("signal").and_then(|v| v.as_u64()).map(|n| n as u32);
                    self.exits.insert(pty_id, (code, sig));
                }
            }
            Incoming::Eof => {}
        }
    }

    #[cfg(unix)]
    fn wait_for_output_sequence(
        &mut self,
        pty_id: u32,
        first: &str,
        second: &str,
        timeout: Duration,
    ) -> String {
        let deadline = Instant::now() + timeout;
        loop {
            let current =
                String::from_utf8_lossy(self.output.get(&pty_id).map(Vec::as_slice).unwrap_or(&[]))
                    .to_string();
            if let Some(pos) = current.find(first) {
                if current[pos + first.len()..].contains(second) {
                    return current;
                }
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(
                !remaining.is_zero(),
                "timed out waiting for '{first}' followed by '{second}' in output:\n{current}"
            );
            match self.rx.recv_timeout(remaining) {
                Ok(msg) => self.record(msg),
                Err(err) => panic!(
                    "timed out waiting for '{first}' followed by '{second}' ({err}) in output:\n{current}"
                ),
            }
        }
    }

    fn wait_for_output(&mut self, pty_id: u32, needle: &str, timeout: Duration) -> String {
        let deadline = Instant::now() + timeout;
        loop {
            let current =
                String::from_utf8_lossy(self.output.get(&pty_id).map(Vec::as_slice).unwrap_or(&[]))
                    .to_string();
            if current.contains(needle) {
                return current;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(
                !remaining.is_zero(),
                "timed out waiting for '{needle}' in pty {pty_id}; got:\n{current}"
            );
            match self.rx.recv_timeout(remaining) {
                Ok(msg) => self.record(msg),
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    panic!("timed out waiting for '{needle}' in pty {pty_id}; got:\n{current}");
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    panic!("channel disconnected waiting for '{needle}' in pty {pty_id}; got:\n{current}");
                }
            }
        }
    }

    fn wait_for_exit(&mut self, pty_id: u32, timeout: Duration) -> (u32, Option<u32>) {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(&info) = self.exits.get(&pty_id) {
                return info;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(
                !remaining.is_zero(),
                "timed out waiting for pty {pty_id} exit"
            );
            match self.rx.recv_timeout(remaining) {
                Ok(msg) => self.record(msg),
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    panic!("timed out waiting for pty {pty_id} exit");
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    panic!("channel disconnected waiting for pty {pty_id} exit");
                }
            }
        }
    }

    fn close_stdin_and_wait(&mut self) -> std::process::ExitStatus {
        self.stdin.take();
        self.child.wait().expect("wait host exit")
    }
}

impl Drop for HostHarness {
    fn drop(&mut self) {
        self.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn ping_and_version_work() {
    let bin = env!("CARGO_BIN_EXE_orca-terminal-host");
    let out = Command::new(bin)
        .arg("--version")
        .output()
        .expect("version");
    assert!(out.status.success());
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(
        stdout.contains("orca-terminal-host 0.2.0"),
        "stdout={stdout}"
    );

    let mut host = HostHarness::start();
    let pong = host.call(json!({ "op": "ping" }));
    assert_eq!(pong["ok"], true);
    assert_eq!(pong["payload"]["pong"], true);
    assert_eq!(pong["payload"]["protocol"], "pty-bridge-v1");

    let shut = host.call(json!({ "op": "shutdown" }));
    assert_eq!(shut["ok"], true);
    assert!(host.close_stdin_and_wait().success());
}

#[cfg(unix)]
#[test]
fn spawn_write_fenced_write_resize_inspect_and_exit_work() {
    let mut host = HostHarness::start();

    let spawned = host.call(json!({
        "op": "spawn",
        "ptyId": 1,
        "file": "/bin/sh",
        "args": ["-i"],
        "env": [
            ["PATH", "/usr/bin:/bin"],
            ["TERM", "xterm-256color"],
            ["ORCA_TEST_TOKEN", "BRIDGE_OK_42"],
            ["PS1", "PROMPT> "]
        ],
        "cols": 90,
        "rows": 30
    }));
    assert_eq!(spawned["ok"], true, "spawned={spawned}");
    let pid = spawned["payload"]["pid"].as_u64().unwrap();
    assert!(pid > 0);
    let pts = spawned["payload"]["ptsName"].as_str().unwrap_or("");
    assert!(pts.starts_with("/dev/"), "unexpected ptsName: {pts}");

    host.wait_for_output(1, "PROMPT>", Duration::from_secs(5));

    // Verify env + write + live fgPgid stamped on EVT_DATA.
    host.write_pty(1, b"echo ENV=$ORCA_TEST_TOKEN\n");
    host.wait_for_output(1, "ENV=BRIDGE_OK_42", Duration::from_secs(5));
    let fg_pgid = *host
        .last_fg_pgid
        .get(&1)
        .expect("fgPgid stamped on EVT_DATA");
    assert!(fg_pgid > 0);

    // Verify fenced write skips when expectedFgPgid mismatches and succeeds when it matches.
    host.fenced_write_pty(1, fg_pgid + 999_999, b"echo SHOULD_NOT_RUN\n");
    host.fenced_write_pty(1, fg_pgid, b"echo FENCED_$ORCA_TEST_TOKEN\n");
    // Wait until the shell returns to PROMPT> (ignoring intervening ANSI sequences such as Bash
    // 5.1+ bracketed paste mode) so readline does not restore its prior winsize.
    let out =
        host.wait_for_output_sequence(1, "FENCED_BRIDGE_OK_42", "PROMPT>", Duration::from_secs(5));
    assert!(
        !out.contains("SHOULD_NOT_RUN"),
        "mismatched fenced write executed:\n{out}"
    );

    // Verify resize propagates to kernel PTY winsize.
    let resized = host.call(json!({ "op": "resize", "ptyId": 1, "cols": 132, "rows": 41 }));
    assert_eq!(resized["ok"], true);
    host.write_pty(1, b"stty size\n");
    host.wait_for_output(1, "41 132", Duration::from_secs(5));

    // Verify inspect returns accurate raw OS facts.
    let inspected = host.call(json!({ "op": "inspect", "ptyId": 1 }));
    assert_eq!(inspected["ok"], true);
    assert_eq!(inspected["payload"]["alive"], true);
    assert_eq!(inspected["payload"]["tty"], pts);
    assert!(inspected["payload"]["fgPgid"].as_i64().unwrap_or(0) > 0);

    // Verify exact exit code.
    host.write_pty(1, b"exit 7\n");
    let (code, sig) = host.wait_for_exit(1, Duration::from_secs(5));
    assert_eq!(code, 7);
    assert_eq!(sig, None);

    assert!(host.close_stdin_and_wait().success());
}

#[cfg(unix)]
#[test]
fn multiplexes_ten_concurrent_ptys_and_cleans_up_on_stdin_eof() {
    let mut host = HostHarness::start();
    for id in 1..=10u32 {
        let resp = host.call(json!({
            "op": "spawn",
            "ptyId": id,
            "file": "/bin/sh",
            "args": ["-c", format!("echo PANE_{id}_DONE; exit {}", id % 5)],
            "cols": 80,
            "rows": 24
        }));
        assert_eq!(resp["ok"], true);
    }
    for id in 1..=10u32 {
        host.wait_for_output(id, &format!("PANE_{id}_DONE"), Duration::from_secs(5));
        let (code, sig) = host.wait_for_exit(id, Duration::from_secs(5));
        assert_eq!(code, id % 5);
        assert_eq!(sig, None);
    }

    // Spawn a long-lived sleeper and verify closing stdin kills it cleanly with zero orphans.
    let sleeper = host.call(json!({
        "op": "spawn",
        "ptyId": 99,
        "file": "/bin/sleep",
        "args": ["60"],
        "cols": 80,
        "rows": 24
    }));
    assert_eq!(sleeper["ok"], true);
    let sleeper_pid = sleeper["payload"]["pid"].as_i64().unwrap() as libc::pid_t;
    assert!(sleeper_pid > 0);

    assert!(host.close_stdin_and_wait().success());

    // Confirm sleeper process was terminated on host stdin EOF.
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        // SAFETY: kill(pid, 0) checks process existence without sending a signal.
        let rc = unsafe { libc::kill(sleeper_pid, 0) };
        if rc != 0 {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "sleeper pid {sleeper_pid} survived host stdin EOF"
        );
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[cfg(windows)]
#[test]
fn ctrl_c_interrupts_conpty_child_of_host_started_in_new_process_group() {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

    // Orca starts the host detached; Windows disables Ctrl+C for a new process group.
    let mut host = HostHarness::start_with(|command| {
        command.creation_flags(CREATE_NEW_PROCESS_GROUP);
    });
    let spawned = host.call(json!({
        "op": "spawn",
        "ptyId": 1,
        "file": "ping.exe",
        "args": ["-n", "60", "127.0.0.1"],
        "cols": 80,
        "rows": 24
    }));
    assert_eq!(spawned["ok"], true, "spawn failed: {spawned}");
    host.wait_for_output(1, "127.0.0.1", Duration::from_secs(10));

    host.write_pty(1, b"\x03");
    host.wait_for_exit(1, Duration::from_secs(10));

    let shut = host.call(json!({ "op": "shutdown" }));
    assert_eq!(shut["ok"], true);
    assert!(host.close_stdin_and_wait().success());
}

#[test]
fn rapid_spawn_cancellations_never_wedge_spawn_workers() {
    let mut host = HostHarness::start();
    #[cfg(unix)]
    let (file, args) = ("/bin/sh", vec!["-c", "echo READY; sleep 30"]);
    #[cfg(windows)]
    let (file, args) = (
        "cmd.exe",
        vec!["/C", "echo READY & ping -n 30 127.0.0.1 >nul"],
    );

    // Exceed the 8-worker spawn pool by 3x, interleaving immediate and slightly-delayed disposes
    // to exercise queued cancellation, in-flight cancellation, and post-publish dispose races.
    let mut expected_ids = Vec::with_capacity(48);
    let mut dispose_ids = Vec::with_capacity(24);
    for wave in 0..3u32 {
        let base = wave * 8 + 1;
        let mut wave_ptys = Vec::with_capacity(8);
        for offset in 0..8u32 {
            let pty_id = base + offset;
            let spawn_id = host.send_cmd_async(json!({
                "op": "spawn",
                "ptyId": pty_id,
                "file": file,
                "args": args,
                "cols": 80,
                "rows": 24
            }));
            expected_ids.push(spawn_id);
            wave_ptys.push(pty_id);
        }
        if wave == 1 {
            std::thread::sleep(Duration::from_millis(2));
        } else if wave == 2 {
            std::thread::sleep(Duration::from_millis(10));
        }
        for pty_id in wave_ptys {
            let dispose_id = host.send_cmd_async(json!({ "op": "dispose", "ptyId": pty_id }));
            expected_ids.push(dispose_id);
            dispose_ids.push(dispose_id);
        }
    }

    let replies = host.wait_for_replies(&expected_ids, Duration::from_secs(15));
    for dispose_id in dispose_ids {
        assert_eq!(
            replies[&dispose_id]["ok"], true,
            "dispose reply {dispose_id} failed: {}",
            replies[&dispose_id]
        );
    }

    // Confirm all workers remain healthy by spawning and completing a fresh PTY afterward.
    #[cfg(unix)]
    let (verify_file, verify_args) = ("/bin/sh", vec!["-c", "echo POOL_HEALTHY; exit 0"]);
    #[cfg(windows)]
    let (verify_file, verify_args) = ("cmd.exe", vec!["/C", "echo POOL_HEALTHY & exit /b 0"]);
    let fresh = host.call(json!({
        "op": "spawn",
        "ptyId": 200,
        "file": verify_file,
        "args": verify_args,
        "cols": 80,
        "rows": 24
    }));
    assert_eq!(fresh["ok"], true, "fresh spawn failed: {fresh}");
    host.wait_for_output(200, "POOL_HEALTHY", Duration::from_secs(10));
    let (code, _) = host.wait_for_exit(200, Duration::from_secs(10));
    assert_eq!(code, 0);

    let shut = host.call(json!({ "op": "shutdown" }));
    assert_eq!(shut["ok"], true);
    assert!(host.close_stdin_and_wait().success());
}
