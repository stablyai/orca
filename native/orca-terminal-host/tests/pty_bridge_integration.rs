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

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn guarded_write_acknowledges_only_the_complete_foreground_message() {
    let mut host = HostHarness::start();
    let spawned = host.call(json!({
        "op": "spawn",
        "ptyId": 1,
        "file": "/bin/sh",
        "args": ["-c", r#"stty raw -echo; printf 'READY'; IFS= read -r msg; printf 'length=%d' "${#msg}""#],
        "cols": 80,
        "rows": 24
    }));
    assert_eq!(spawned["ok"], true);
    host.wait_for_output(1, "READY", Duration::from_secs(5));
    let group = host.last_fg_pgid[&1];
    assert!(group > 0);
    let inspect = host.call(json!({ "op": "inspect", "ptyId": 1 }));
    let leader = inspect["payload"]["foregroundLeader"].as_str().unwrap();
    for (pgid, identity) in [(group + 1, leader), (group, "stale")] {
        let refused = host.call(json!({
            "op": "writeToForeground", "ptyId": 1, "expectedFgPgid": pgid,
            "expectedLeader": identity, "data": "wrong"
        }));
        assert_eq!(refused["payload"], false);
    }
    let accepted = host.call(json!({
        "op": "writeToForeground", "ptyId": 1, "expectedFgPgid": group,
        "expectedLeader": leader, "data": format!("{}\n", "x".repeat(4096))
    }));
    assert_eq!(accepted["payload"], true);
    host.wait_for_output(1, "length=4096", Duration::from_secs(5));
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

#[cfg(windows)]
#[test]
fn early_ctrl_c_during_shell_startup_does_not_kill_powershell() {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

    let mut host = HostHarness::start_with(|command| {
        command.creation_flags(CREATE_NEW_PROCESS_GROUP);
    });
    // Exercise both -NoLogo (first visible byte is the prompt) and default logo banner
    // (where PowerShell prints its banner before binding its break handler).
    let cases: &[(&[&str], u64)] = &[
        (&["-NoLogo", "-NoProfile"], 0),
        (&["-NoLogo", "-NoProfile"], 20),
        (&["-NoProfile"], 0),
    ];
    for (idx, (args, delay_ms)) in cases.iter().enumerate() {
        let pty_id = (idx + 1) as u32;
        let spawned = host.call(json!({
            "op": "spawn",
            "ptyId": pty_id,
            "file": "powershell.exe",
            "args": args,
            "cols": 80,
            "rows": 24
        }));
        assert_eq!(spawned["ok"], true, "spawn failed: {spawned}");
        if *delay_ms > 0 {
            std::thread::sleep(Duration::from_millis(*delay_ms));
        }
        host.write_pty(pty_id, b"\x03");
        host.wait_for_output(pty_id, "PS ", Duration::from_secs(15));
        // Allow the post-visible settle window (100ms) to flush the deferred Ctrl+C before typing
        // the liveness command so Ctrl+C neither kills the shell nor cancels the probe line.
        std::thread::sleep(Duration::from_millis(250));
        while let Ok(msg) = host.rx.try_recv() {
            host.record(msg);
        }
        assert!(
            !host.exits.contains_key(&pty_id),
            "PowerShell ({args:?}) exited early after {delay_ms}ms Ctrl+C: {:?}",
            host.exits.get(&pty_id)
        );
        // Evaluate an expression so raw command echo cannot satisfy the output check.
        host.write_pty(pty_id, b"echo (\"STARTUP_\" + \"CTRL_C_ALIVE\")\r");
        host.wait_for_output(pty_id, "STARTUP_CTRL_C_ALIVE", Duration::from_secs(15));
        let disposed = host.call(json!({ "op": "dispose", "ptyId": pty_id }));
        assert_eq!(disposed["ok"], true);
    }

    let shut = host.call(json!({ "op": "shutdown" }));
    assert_eq!(shut["ok"], true);
    assert!(host.close_stdin_and_wait().success());
}

#[cfg(windows)]
#[test]
fn early_ctrl_c_still_interrupts_ping_and_silent_sleep_at_zero_delay() {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const STATUS_CONTROL_C_EXIT: u32 = 0xC000_013A;

    let mut host = HostHarness::start_with(|command| {
        command.creation_flags(CREATE_NEW_PROCESS_GROUP);
    });

    // 1. Visible command (`ping`): Ctrl+C flushes shortly after `127.0.0.1` appears (locale-independent) and stops it.
    let spawned = host.call(json!({
        "op": "spawn",
        "ptyId": 1,
        "file": "cmd.exe",
        "args": ["/c", "ping", "-n", "60", "127.0.0.1"],
        "cols": 80,
        "rows": 24
    }));
    assert_eq!(spawned["ok"], true, "spawn failed: {spawned}");
    host.write_pty(1, b"\x03");
    host.wait_for_output(1, "127.0.0.1", Duration::from_secs(10));
    let (ping_code, _) = host.wait_for_exit(1, Duration::from_secs(10));
    assert_eq!(
        ping_code, STATUS_CONTROL_C_EXIT,
        "expected ping to exit with STATUS_CONTROL_C_EXIT (0xC000013A), got {ping_code:#x}"
    );

    // 2. Silent command (`Start-Sleep`): bounded 5s startup grace still releases Ctrl+C and stops it.
    let spawned_sleep = host.call(json!({
        "op": "spawn",
        "ptyId": 2,
        "file": "powershell.exe",
        "args": ["-NoLogo", "-NoProfile", "-Command", "Start-Sleep -Seconds 60"],
        "cols": 80,
        "rows": 24
    }));
    assert_eq!(spawned_sleep["ok"], true, "spawn failed: {spawned_sleep}");
    let sleep_started = Instant::now();
    host.write_pty(2, b"\x03");
    let (sleep_code, _) = host.wait_for_exit(2, Duration::from_secs(12));
    let sleep_elapsed = sleep_started.elapsed();
    assert_ne!(
        sleep_code, 0,
        "expected Start-Sleep to be interrupted, got exit 0"
    );
    assert!(
        sleep_elapsed >= Duration::from_secs(4),
        "Start-Sleep exited too early ({sleep_elapsed:?}, code {sleep_code:#x}); expected 5s startup grace before interrupt"
    );
    let sleep_out = String::from_utf8_lossy(host.output.get(&2).map(Vec::as_slice).unwrap_or(&[]));
    assert!(
        !sleep_out.contains("Exception") && !sleep_out.contains("CategoryInfo"),
        "Start-Sleep failed with PowerShell error instead of Ctrl+C: {sleep_out}"
    );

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

#[cfg(unix)]
fn decode_base64(input: &str) -> Vec<u8> {
    fn val(b: u8) -> u8 {
        match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => panic!("invalid base64 byte: {b}"),
        }
    }
    let bytes = input.as_bytes();
    assert_eq!(bytes.len() % 4, 0, "base64 length must be multiple of 4");
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    let mut i = 0;
    while i < bytes.len() {
        let a = val(bytes[i]);
        let b = val(bytes[i + 1]);
        out.push((a << 2) | (b >> 4));
        if bytes[i + 2] != b'=' {
            let c = val(bytes[i + 2]);
            out.push((b << 4) | (c >> 2));
            if bytes[i + 3] != b'=' {
                let d = val(bytes[i + 3]);
                out.push((c << 6) | d);
            }
        }
        i += 4;
    }
    out
}

#[cfg(unix)]
struct ListenClient {
    writer: std::os::unix::net::UnixStream,
    rx: Receiver<Incoming>,
    next_id: u64,
    output: HashMap<u32, Vec<u8>>,
    exits: HashMap<u32, (u32, Option<u32>)>,
}

#[cfg(unix)]
impl ListenClient {
    fn connect(socket_path: &std::path::Path) -> Self {
        let stream = std::os::unix::net::UnixStream::connect(socket_path).expect("connect socket");
        let writer = stream.try_clone().expect("clone socket");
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
            writer,
            rx,
            next_id: 1,
            output: HashMap::new(),
            exits: HashMap::new(),
        }
    }

    fn call(&mut self, mut cmd: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        cmd.as_object_mut()
            .expect("cmd object")
            .insert("id".to_string(), json!(id));
        let payload = serde_json::to_vec(&cmd).expect("encode cmd");
        let len = (payload.len() as u32).to_be_bytes();
        let mut header = [0u8; 5];
        header[..4].copy_from_slice(&len);
        header[4] = KIND_CMD_JSON;
        self.writer.write_all(&header).expect("write header");
        self.writer.write_all(&payload).expect("write payload");
        self.writer.flush().expect("flush");

        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(!remaining.is_zero(), "timed out waiting for reply {id}");
            match self.rx.recv_timeout(remaining).expect("recv reply") {
                Incoming::Json(val) if val.get("id").and_then(|v| v.as_u64()) == Some(id) => {
                    return val;
                }
                other => self.record(other),
            }
        }
    }

    fn record(&mut self, msg: Incoming) {
        match msg {
            Incoming::Data { pty_id, bytes, .. } => {
                self.output
                    .entry(pty_id)
                    .or_default()
                    .extend_from_slice(&bytes);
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

    fn wait_for_output(&mut self, pty_id: u32, needle: &str, timeout: Duration) {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(bytes) = self.output.get(&pty_id) {
                if String::from_utf8_lossy(bytes).contains(needle) {
                    return;
                }
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(
                !remaining.is_zero(),
                "timed out waiting for '{needle}' in pty {pty_id}"
            );
            let msg = self.rx.recv_timeout(remaining).expect("recv output");
            self.record(msg);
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
                "timed out waiting for exit of pty {pty_id}"
            );
            let msg = self.rx.recv_timeout(remaining).expect("recv exit");
            self.record(msg);
        }
    }
}

#[cfg(unix)]
impl Drop for ListenClient {
    fn drop(&mut self) {
        let _ = self.writer.shutdown(std::net::Shutdown::Both);
    }
}

#[cfg(unix)]
struct ListenHostGuard {
    child: Child,
    dir: std::path::PathBuf,
}

#[cfg(unix)]
impl Drop for ListenHostGuard {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[cfg(unix)]
#[test]
fn listen_preserves_meta_512k_replay_ring_and_pending_exit_across_controller_drop() {
    const REPLAY_CAP: usize = 512 * 1024;

    // Keep socket path short so macOS sun_path (104 bytes) never overflows under long TMPDIR.
    let tmp_dir = std::path::PathBuf::from(format!("/tmp/oh-r-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp_dir);
    std::fs::create_dir_all(&tmp_dir).expect("create temp dir");
    let socket_path = tmp_dir.join("h.sock");
    let token_path = tmp_dir.join("h.tok");
    let exit_trigger = tmp_dir.join("ex.go");
    let token = "0123456789abcdef0123456789abcdef";
    std::fs::write(&token_path, format!("{token}\n")).expect("write token");

    let bin = env!("CARGO_BIN_EXE_orca-terminal-host");
    let child = Command::new(bin)
        .args([
            "--listen",
            socket_path.to_str().unwrap(),
            "--token-file",
            token_path.to_str().unwrap(),
            "--idle-timeout-ms",
            "5000",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("spawn --listen host");
    let mut host = ListenHostGuard {
        child,
        dir: tmp_dir,
    };

    let wait_deadline = Instant::now() + Duration::from_secs(5);
    while !socket_path.exists() {
        assert!(Instant::now() < wait_deadline, "host socket never appeared");
        std::thread::sleep(Duration::from_millis(20));
    }

    let meta_alpha = r#"{"sessionId":"sess-alpha","shell":"/bin/sh"}"#;
    let streamed_pty1: Vec<u8>;
    let pty2_pid: i32;

    {
        let mut ctrl1 = ListenClient::connect(&socket_path);
        let hello1 = ctrl1.call(json!({
            "op": "hello",
            "token": token,
            "claimController": false,
            "startBuffered": false
        }));
        assert_eq!(hello1["ok"], true, "hello1 failed: {hello1}");

        let legacy_claim = json!({"op": "hello", "token": token, "claimController": true});
        for finish in ["abortHandover", "resumeStream"] {
            assert_eq!(ctrl1.call(json!({"op": "prepareHandover"}))["ok"], true);
            assert_eq!(ctrl1.call(json!({"op": finish}))["ok"], true);
            let mut delayed = ListenClient::connect(&socket_path);
            assert_eq!(delayed.call(legacy_claim.clone())["error"], "handover_expired");
            assert_eq!(ctrl1.call(json!({"op": "ping"}))["ok"], true);
        }
        assert_eq!(ctrl1.call(json!({"op": "prepareHandover"}))["ok"], true);
        let mut successor = ListenClient::connect(&socket_path);
        assert_eq!(successor.call(legacy_claim)["ok"], true);
        assert_eq!(successor.call(json!({"op": "resumeStream"}))["ok"], true);
        ctrl1 = successor;

        // Oversized meta (> 16 KiB) must be rejected before spawning.
        let oversized = ctrl1.call(json!({
            "op": "spawn",
            "ptyId": 99,
            "file": "/bin/sh",
            "args": ["-c", "echo NOPE"],
            "cols": 80,
            "rows": 24,
            "meta": "x".repeat(16 * 1024 + 1)
        }));
        assert_eq!(oversized["ok"], false, "oversized meta should fail");

        // PTY 1: spawned with meta, writes > 512 KiB while live, then stays open.
        let spawn1 = ctrl1.call(json!({
            "op": "spawn",
            "ptyId": 1,
            "file": "/bin/sh",
            "args": [
                "-c",
                "awk 'BEGIN { for (i = 0; i < 10000; i++) printf \"LINE_%05d_0123456789abcdef0123456789abcdef0123456789abcdef\\n\", i }'; printf 'LIVE_DONE\\n'; sleep 30"
            ],
            "cols": 80,
            "rows": 24,
            "meta": meta_alpha
        }));
        assert_eq!(spawn1["ok"], true, "spawn1 failed: {spawn1}");

        // PTY 2: spawned with meta, exits with code 9 while no controller is attached.
        let spawn2 = ctrl1.call(json!({
            "op": "spawn",
            "ptyId": 2,
            "file": "/bin/sh",
            "args": [
                "-c",
                format!(
                    "printf 'EXIT_PRE\\n'; while [ ! -f '{}' ]; do sleep 0.02; done; printf 'EXIT_GAP\\n'; exit 9",
                    exit_trigger.display()
                )
            ],
            "cols": 80,
            "rows": 24,
            "meta": r#"{"sessionId":"sess-exiting"}"#
        }));
        assert_eq!(spawn2["ok"], true, "spawn2 failed: {spawn2}");
        pty2_pid = spawn2["payload"]["pid"].as_i64().unwrap() as i32;

        // PTY 3: spawned without meta (old-client compat), stays alive.
        let spawn3 = ctrl1.call(json!({
            "op": "spawn",
            "ptyId": 3,
            "file": "/bin/sh",
            "args": ["-c", "printf 'NO_META_READY\\n'; sleep 30"],
            "cols": 80,
            "rows": 24
        }));
        assert_eq!(spawn3["ok"], true, "spawn3 failed: {spawn3}");

        ctrl1.wait_for_output(1, "LIVE_DONE", Duration::from_secs(10));
        ctrl1.wait_for_output(2, "EXIT_PRE", Duration::from_secs(5));
        ctrl1.wait_for_output(3, "NO_META_READY", Duration::from_secs(5));

        streamed_pty1 = ctrl1.output.get(&1).cloned().unwrap_or_default();
        assert!(
            streamed_pty1.len() > REPLAY_CAP,
            "expected > {REPLAY_CAP} bytes streamed, got {}",
            streamed_pty1.len()
        );
        // Drop ctrl1 abruptly without detach (simulates daemon crash).
    }
    // Brief grace for server reader thread to observe EOF and clear active controller.
    std::thread::sleep(Duration::from_millis(50));

    // Trigger PTY 2 gap output + exit while disconnected.
    std::fs::write(&exit_trigger, "go").expect("write exit trigger");
    let exit_deadline = Instant::now() + Duration::from_secs(5);
    loop {
        // SAFETY: kill(pid, 0) only probes process liveness.
        let alive = unsafe { libc::kill(pty2_pid, 0) } == 0;
        if !alive {
            break;
        }
        assert!(Instant::now() < exit_deadline, "pty2 never exited");
        std::thread::sleep(Duration::from_millis(20));
    }
    // Brief grace for host waiter/reader threads to enqueue Exit into pending.
    std::thread::sleep(Duration::from_millis(100));

    // Connect controller 2 in buffered recovery mode.
    let mut ctrl2 = ListenClient::connect(&socket_path);
    let hello2 = ctrl2.call(json!({
        "op": "hello",
        "token": token,
        "claimController": false,
        "startBuffered": true
    }));
    assert_eq!(hello2["ok"], true, "hello2 failed: {hello2}");

    let sessions = hello2["payload"]["sessions"].as_array().unwrap();
    let s1 = sessions.iter().find(|s| s["ptyId"] == 1).expect("pty 1 present");
    assert_eq!(s1["meta"].as_str(), Some(meta_alpha));
    let s3 = sessions.iter().find(|s| s["ptyId"] == 3).expect("pty 3 present");
    assert!(s3.get("meta").is_none(), "pty 3 should omit meta: {s3}");
    let exited = hello2["payload"]["exitedSessions"].as_array().unwrap();
    assert!(
        exited
            .iter()
            .any(|e| e["ptyId"] == 2 && e["exitCode"] == 9),
        "expected pty 2 in exitedSessions: {exited:?}"
    );

    // getReplayBuffer(1) must return exact newest 512 KiB of streamed_pty1.
    let replay1 = ctrl2.call(json!({ "op": "getReplayBuffer", "ptyId": 1 }));
    assert_eq!(replay1["ok"], true, "replay1 failed: {replay1}");
    assert_eq!(replay1["payload"]["truncated"], true);
    let replay1_bytes = decode_base64(replay1["payload"]["dataBase64"].as_str().unwrap());
    assert_eq!(replay1_bytes.len(), REPLAY_CAP);
    assert_eq!(
        replay1_bytes.as_slice(),
        &streamed_pty1[streamed_pty1.len() - REPLAY_CAP..],
        "replay buffer must match exact newest 512 KiB"
    );

    // getReplayBuffer(2) returns pre-drop + gap output and clears pending Data while keeping Exit.
    let replay2 = ctrl2.call(json!({ "op": "getReplayBuffer", "ptyId": 2 }));
    assert_eq!(replay2["ok"], true, "replay2 failed: {replay2}");
    let replay2_text =
        String::from_utf8_lossy(&decode_base64(replay2["payload"]["dataBase64"].as_str().unwrap()))
            .to_string();
    assert!(replay2_text.contains("EXIT_PRE"), "missing EXIT_PRE: {replay2_text}");
    assert!(replay2_text.contains("EXIT_GAP"), "missing EXIT_GAP: {replay2_text}");

    // resumeStream delivers preserved Exit event for PTY 2 with zero duplicate Data frames.
    let resumed = ctrl2.call(json!({ "op": "resumeStream" }));
    assert_eq!(resumed["ok"], true, "resumeStream failed: {resumed}");
    let (exit_code, _) = ctrl2.wait_for_exit(2, Duration::from_secs(5));
    assert_eq!(exit_code, 9);
    assert!(
        ctrl2.output.get(&2).is_none_or(Vec::is_empty),
        "pending Data frames for pty 2 should have been cleared by getReplayBuffer"
    );

    let shut = ctrl2.call(json!({ "op": "shutdown" }));
    assert_eq!(shut["ok"], true);
    let _ = host.child.wait();
}

#[cfg(unix)]
const LISTEN_TOKEN: &str = "0123456789abcdef0123456789abcdef";

/// A `--listen` host whose crash orphans become due after 200 ms.
#[cfg(unix)]
fn start_listen_host(tag: &str) -> (ListenHostGuard, std::path::PathBuf) {
    let tmp_dir = std::path::PathBuf::from(format!("/tmp/oh-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp_dir);
    std::fs::create_dir_all(&tmp_dir).expect("create temp dir");
    let socket_path = tmp_dir.join("h.sock");
    let token_path = tmp_dir.join("h.tok");
    std::fs::write(&token_path, format!("{LISTEN_TOKEN}\n")).expect("write token");
    let child = Command::new(env!("CARGO_BIN_EXE_orca-terminal-host"))
        .args([
            "--listen",
            socket_path.to_str().unwrap(),
            "--token-file",
            token_path.to_str().unwrap(),
            "--crash-orphan-ttl-ms",
            "200",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("spawn --listen host");
    let guard = ListenHostGuard {
        child,
        dir: tmp_dir,
    };
    // The socket file appears at bind, before listen: wait until a connect succeeds.
    let deadline = Instant::now() + Duration::from_secs(5);
    while std::os::unix::net::UnixStream::connect(&socket_path).is_err() {
        assert!(Instant::now() < deadline, "host socket never accepted a connection");
        std::thread::sleep(Duration::from_millis(20));
    }
    (guard, socket_path)
}

#[cfg(unix)]
fn hello(client: &mut ListenClient, claim: bool) -> Value {
    let reply = client.call(json!({
        "op": "hello",
        "token": LISTEN_TOKEN,
        "claimController": claim,
        "startBuffered": claim
    }));
    assert_eq!(reply["ok"], true, "hello failed: {reply}");
    reply
}

#[cfg(unix)]
fn spawn_sleeper(client: &mut ListenClient, pty_id: u32) -> i32 {
    spawn_script(client, pty_id, "sleep 60")
}

#[cfg(unix)]
fn spawn_script(client: &mut ListenClient, pty_id: u32, script: &str) -> i32 {
    let reply = client.call(json!({
        "op": "spawn",
        "ptyId": pty_id,
        "file": "/bin/sh",
        "args": ["-c", script],
        "cols": 80,
        "rows": 24
    }));
    assert_eq!(reply["ok"], true, "spawn {pty_id} failed: {reply}");
    reply["payload"]["pid"].as_i64().unwrap() as i32
}

#[cfg(unix)]
fn pid_alive(pid: i32) -> bool {
    // SAFETY: kill(pid, 0) only probes process liveness.
    unsafe { libc::kill(pid, 0) == 0 }
}

/// Crashes a controller owning PTY 1 (`orphan_script`) and PTY 2, then has a successor adopt PTY 2.
#[cfg(unix)]
fn assert_crash_reaps_unclaimed_pty(tag: &str, orphan_script: &str, write_fails_first: bool) {
    let (_host, socket_path) = start_listen_host(tag);
    let (orphan_pid, adopted_pid) = {
        let mut crashed = ListenClient::connect(&socket_path);
        hello(&mut crashed, false);
        let pids = (
            spawn_script(&mut crashed, 1, orphan_script),
            spawn_sleeper(&mut crashed, 2),
        );
        if write_fails_first {
            // Stop reading but keep the host's read side open, so its next output write fails first.
            crashed
                .writer
                .shutdown(std::net::Shutdown::Read)
                .expect("shut down read side");
            std::thread::sleep(Duration::from_millis(300));
        }
        pids
        // Dropped without detach: the daemon died.
    };
    let mut successor = ListenClient::connect(&socket_path);
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        // The successor's hello may race the host noticing the broken stream.
        let reply = successor.call(json!({
            "op": "hello", "token": LISTEN_TOKEN, "claimController": false
        }));
        if reply["ok"] == true {
            break;
        }
        assert!(Instant::now() < deadline, "successor hello never succeeded: {reply}");
        std::thread::sleep(Duration::from_millis(20));
        successor = ListenClient::connect(&socket_path);
    }
    let replay = successor.call(json!({ "op": "getReplayBuffer", "ptyId": 2 }));
    assert_eq!(replay["ok"], true, "replay failed: {replay}");

    let deadline = Instant::now() + Duration::from_secs(10);
    while pid_alive(orphan_pid) {
        assert!(Instant::now() < deadline, "crashed controller's pty 1 was never reaped");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(pid_alive(adopted_pid), "pty 2 was adopted through its replay and must survive");
}

/// A dead daemon's PTYs are unreachable until crash adoption ships; without reaping they leak.
#[cfg(unix)]
#[test]
fn listen_reaps_unclaimed_ptys_of_a_crashed_controller_and_keeps_adopted_ones() {
    assert_crash_reaps_unclaimed_pty("crash", "sleep 60", false);
}

/// A PTY writing output sees the crash as a failed write, not as the read loop ending.
#[cfg(unix)]
#[test]
fn listen_reaps_a_busy_pty_of_a_crashed_controller() {
    assert_crash_reaps_unclaimed_pty("busy", "while :; do echo busy; done", true);
}

/// Several reaper ticks past the 200 ms TTL.
#[cfg(unix)]
const PAST_CRASH_ORPHAN_TTL: Duration = Duration::from_millis(2_500);

/// A PTY left by a clean detach is not a crash orphan.
#[cfg(unix)]
#[test]
fn listen_never_reaps_a_pty_left_by_detach() {
    let (_host, socket_path) = start_listen_host("detach");
    let mut ctrl = ListenClient::connect(&socket_path);
    hello(&mut ctrl, false);
    let pid = spawn_sleeper(&mut ctrl, 1);
    assert_eq!(ctrl.call(json!({ "op": "detach" }))["ok"], true);
    drop(ctrl);
    std::thread::sleep(PAST_CRASH_ORPHAN_TTL);
    assert!(pid_alive(pid), "detached pty 1 must survive");
}

/// A controller that dies with a handover window open leaves its PTYs to the handover, even once a
/// plain controller connects and closes the window.
#[cfg(unix)]
#[test]
fn listen_never_reaps_a_pty_left_by_a_crash_in_a_handover_window() {
    let (_host, socket_path) = start_listen_host("hwin");
    let pid = {
        let mut crashed = ListenClient::connect(&socket_path);
        hello(&mut crashed, false);
        let pid = spawn_sleeper(&mut crashed, 1);
        assert_eq!(crashed.call(json!({ "op": "prepareHandover" }))["ok"], true);
        pid
        // Dropped mid-handover without detach.
    };
    let mut plain = ListenClient::connect(&socket_path);
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        // The plain hello may race the host noticing the broken stream.
        let reply = plain.call(json!({
            "op": "hello", "token": LISTEN_TOKEN, "claimController": false
        }));
        if reply["ok"] == true {
            break;
        }
        assert!(Instant::now() < deadline, "plain hello never succeeded: {reply}");
        std::thread::sleep(Duration::from_millis(20));
        plain = ListenClient::connect(&socket_path);
    }
    std::thread::sleep(PAST_CRASH_ORPHAN_TTL);
    assert!(pid_alive(pid), "pty 1 left in a handover window must survive");
}
