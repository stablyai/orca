//! Binary pipe/loopback checks for regressions that break an agent's pipe, drop Cursor/Jcode
//! events, or let vetoed/cut-off runs stall or send false late reports.

use std::io::{self, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Command, Stdio};
#[cfg(unix)]
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const BIN: &str = env!("CARGO_BIN_EXE_orca-agent-hook");
const JCODE_ARGS: &[&str] = &["payload=JCODE_HOOK_PAYLOAD", "hook_event_name=JCODE_HOOK_EVENT"];

fn hook_cmd(args: &[&str], envs: &[(&str, &str)]) -> Command {
    let mut cmd = Command::new(BIN);
    for (key, _) in std::env::vars_os() {
        let k = key.to_string_lossy();
        if ["ORCA_", "CLAUDE_", "CODEBUDDY_", "GROK_", "DEVIN_", "JCODE_"].iter().any(|p| k.starts_with(p)) {
            cmd.env_remove(key);
        }
    }
    cmd.args(args).envs(envs.iter().copied());
    cmd
}

struct RunResult {
    code: Option<i32>,
    stdout: Vec<u8>,
    write: io::Result<()>,
    write_ended: Duration,
    elapsed: Duration,
}

/// Runs the helper under one deadline covering stdin writes, process exit, and stdout reads.
/// Kills and reaps the child before failing if the deadline passes.
fn run_hook(mut cmd: Command, input: &[u8], close_stdin: bool, timeout: Duration) -> RunResult {
    let start = Instant::now();
    let deadline = start + timeout;
    let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let (mut stdin, mut stdout) = (child.stdin.take().unwrap(), child.stdout.take().unwrap());
    let (done_tx, done_rx) = mpsc::channel::<()>();
    let (write_tx, write_rx) = mpsc::channel::<(io::Result<()>, Duration)>();
    let input = input.to_vec();
    thread::spawn(move || {
        let res = if input.is_empty() { Ok(()) } else { stdin.write_all(&input).and_then(|()| stdin.flush()) };
        let ended = start.elapsed();
        if !close_stdin {
            let _ = done_rx.recv();
        }
        drop(stdin);
        let _ = write_tx.send((res, ended));
    });
    let (out_tx, out_rx) = mpsc::channel::<io::Result<Vec<u8>>>();
    thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = out_tx.send(stdout.read_to_end(&mut buf).map(|_| buf));
    });
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        let Some(rem) = deadline.checked_duration_since(Instant::now()) else {
            let _ = child.kill();
            let _ = child.wait();
            drop(done_tx);
            panic!("hook helper did not exit within {timeout:?}");
        };
        thread::sleep(rem.min(Duration::from_millis(10)));
    };
    let elapsed = start.elapsed();
    drop(done_tx);
    let (write, write_ended) = write_rx
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .unwrap_or_else(|_| panic!("stdin writer did not finish within {timeout:?}"));
    let stdout = out_rx
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .unwrap_or_else(|_| panic!("stdout reader did not finish within {timeout:?}"))
        .unwrap();
    RunResult { code: status.code(), stdout, write, write_ended, elapsed }
}

/// A helper whose limit is 700 ms stops reading after 300 ms, so a delayed write may find the pipe closed.
fn assert_written_or_cut_off(run: &RunResult) {
    if let Err(error) = &run.write {
        assert_eq!(error.kind(), io::ErrorKind::BrokenPipe, "{error}");
        assert!(run.write_ended >= Duration::from_millis(300), "stdin closed within {:?}", run.write_ended);
    }
}

fn request_complete(buf: &[u8]) -> bool {
    let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") else { return false };
    let len = String::from_utf8_lossy(&buf[..end])
        .lines()
        .find_map(|l| l.split_once(':').filter(|(n, _)| n.eq_ignore_ascii_case("content-length")))
        .and_then(|(_, v)| v.trim().parse::<usize>().ok())
        .unwrap_or(0);
    buf.len() >= end + 4 + len
}

fn read_request_before(stream: &mut TcpStream, deadline: Instant) -> Option<String> {
    let (mut buf, mut tmp) = (Vec::new(), [0u8; 4096]);
    loop {
        stream.set_read_timeout(Some(deadline.checked_duration_since(Instant::now())?)).ok()?;
        match stream.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&tmp[..n]);
                if request_complete(&buf) { break; }
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return None,
        }
    }
    Some(String::from_utf8_lossy(&buf).into_owned())
}

struct TestListener {
    port: String,
    #[cfg(unix)]
    stop: Arc<AtomicBool>,
    handle: thread::JoinHandle<Vec<String>>,
}

impl TestListener {
    fn join(self) -> Vec<String> { self.handle.join().unwrap() }
    #[cfg(unix)]
    fn finish(self) -> Vec<String> {
        self.stop.store(true, Ordering::Relaxed);
        self.handle.join().unwrap()
    }
}

/// Bounded listener sharing one absolute deadline across accept, read, delay, and reply.
fn spawn_listener(expected: Option<usize>, wait: Duration, delay_if: fn(&str) -> Duration) -> TestListener {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port().to_string();
    listener.set_nonblocking(true).unwrap();
    #[cfg(unix)]
    let stop = Arc::new(AtomicBool::new(false));
    #[cfg(unix)]
    let stop_flag = Arc::clone(&stop);
    let handle = thread::spawn(move || {
        let deadline = Instant::now() + wait;
        let requests = Arc::new(Mutex::new(Vec::new()));
        let (mut workers, mut accepted) = (Vec::new(), 0usize);
        while Instant::now() < deadline && expected.is_none_or(|n| accepted < n) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    accepted += 1;
                    let reqs = Arc::clone(&requests);
                    workers.push(thread::spawn(move || {
                        let _ = stream.set_nonblocking(false);
                        let Some(req) = read_request_before(&mut stream, deadline) else { return };
                        let delay = delay_if(&req);
                        if !delay.is_zero() {
                            if let Some(rem) = deadline.checked_duration_since(Instant::now()) {
                                thread::sleep(delay.min(rem));
                            }
                        }
                        reqs.lock().unwrap().push(req);
                        if let Some(rem) = deadline.checked_duration_since(Instant::now()) {
                            let _ = stream.set_write_timeout(Some(rem));
                            let _ = stream.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
                        }
                    }));
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    #[cfg(unix)]
                    if stop_flag.load(Ordering::Relaxed) { break; }
                    let Some(rem) = deadline.checked_duration_since(Instant::now()) else { break };
                    thread::sleep(rem.min(Duration::from_millis(10)));
                }
                Err(_) => break,
            }
        }
        for worker in workers { let _ = worker.join(); }
        Arc::try_unwrap(requests).unwrap().into_inner().unwrap()
    });
    TestListener {
        port,
        #[cfg(unix)]
        stop,
        handle,
    }
}

fn no_delay(_: &str) -> Duration { Duration::ZERO }

fn run_jcode(port: &str, limit: &str, input: &[u8], close_stdin: bool, timeout: Duration) -> RunResult {
    let args = ["post", "jcode", limit, JCODE_ARGS[0], JCODE_ARGS[1]];
    let envs = [
        ("ORCA_AGENT_HOOK_PORT", port), ("ORCA_AGENT_HOOK_TOKEN", "tok"), ("ORCA_PANE_KEY", "p"),
        ("JCODE_HOOK_PAYLOAD", r#"{"a":1}"#), ("JCODE_HOOK_EVENT", "pre_tool"),
    ];
    run_hook(hook_cmd(&args, &envs), input, close_stdin, timeout)
}

fn assert_jcode_event(reqs: &[String]) {
    assert_eq!(reqs.len(), 1);
    assert!(reqs[0].starts_with("POST /hook/jcode HTTP/1.1\r\n"));
    assert!(reqs[0].contains("hook_event_name=pre_tool") && reqs[0].contains("payload=%7B%22a%22%3A1%7D"));
}

#[test]
fn post_drains_oversized_stdin_without_breaking_pipe_and_keeps_env_payload() {
    // Harm: breaking the pipe fails the agent's write, drops Jcode's payload=ENV_VAR event, and
    // misclassifying completed oversize input as cut off burns the two-day telemetry window.
    let server = spawn_listener(Some(1), Duration::from_secs(5), no_delay);
    let oversized = vec![b'x'; 2 * 1024 * 1024];
    let run = run_jcode(&server.port, "4000", &oversized, true, Duration::from_secs(5));
    run.write.expect("jcode pipe broke before EOF");
    assert_eq!(run.code, Some(17));
    assert_jcode_event(&server.join());

    let server = spawn_listener(Some(1), Duration::from_millis(400), no_delay);
    let mut oversized_json = Vec::with_capacity(oversized.len() + 2);
    oversized_json.push(b'{');
    oversized_json.extend_from_slice(&oversized);
    oversized_json.push(b'}');
    let envs = [("ORCA_AGENT_HOOK_PORT", server.port.as_str()), ("ORCA_AGENT_HOOK_TOKEN", "tok")];
    let run = run_hook(hook_cmd(&["post", "codex", "4000"], &envs), &oversized_json, true, Duration::from_secs(5));
    run.write.expect("oversize stdin pipe broke before EOF");
    assert_eq!(run.code, Some(17));
    assert!(server.join().is_empty(), "oversize input with EOF is dropped, not cut off");
}

#[test]
fn post_with_env_payload_posts_on_held_open_stdin() {
    // Harm: disabling JSON scanning or aborting on drain timeout drops a complete Jcode event
    // when the caller keeps stdin open.
    let server = spawn_listener(Some(1), Duration::from_secs(5), no_delay);
    let run = run_jcode(&server.port, "6000", b"{}", false, Duration::from_secs(5));
    run.write.unwrap();
    assert_eq!(run.code, Some(17));
    assert!(run.elapsed < Duration::from_secs(3), "held-open {{}} stalled for {:?}", run.elapsed);
    assert_jcode_event(&server.join());

    // The helper keeps only 400 ms for the post here, which a loaded CI runner can miss.
    let mut reqs = Vec::new();
    for _ in 0..3 {
        let server = spawn_listener(Some(1), Duration::from_secs(2), no_delay);
        let run = run_jcode(&server.port, "700", b"{\"half\":", false, Duration::from_secs(5));
        assert_written_or_cut_off(&run);
        assert_eq!(run.code, Some(17));
        reqs = server.join();
        if !reqs.is_empty() { break; }
    }
    assert_jcode_event(&reqs);
}

#[test]
fn post_accepts_bom_prefixed_json_on_held_open_pipe_verbatim() {
    // Harm: Cursor on Windows prepends UTF-8 BOMs on an open pipe; missing completion drops the event.
    let server = spawn_listener(Some(1), Duration::from_secs(5), no_delay);
    let envs = [("ORCA_AGENT_HOOK_PORT", server.port.as_str()), ("ORCA_AGENT_HOOK_TOKEN", "tok")];
    let run = run_hook(hook_cmd(&["post", "cursor", "6000"], &envs), b"\xEF\xBB\xBF\xEF\xBB\xBF{}", false, Duration::from_secs(5));
    run.write.unwrap();
    assert_eq!(run.code, Some(17));
    assert!(run.elapsed < Duration::from_secs(3), "held-open BOM json stalled for {:?}", run.elapsed);
    let reqs = server.join();
    assert_eq!(reqs.len(), 1);
    assert!(reqs[0].starts_with("POST /hook/cursor HTTP/1.1\r\n") && reqs[0].contains("payload=%EF%BB%BF%EF%BB%BF%7B%7D"));
}

#[test]
fn vetoed_claude_replies_without_opening_endpoint_or_reporting() {
    // Harm: background Claude stalling on an endpoint file hangs 8 s and sends false claude/files telemetry.
    let server = spawn_listener(Some(1), Duration::from_millis(400), no_delay);
    let cmd = hook_cmd(
        &["claude"],
        &[("ORCA_PANE_KEY", "p"), ("ORCA_AGENT_HOOK_PORT", &server.port),
          ("ORCA_AGENT_HOOK_TOKEN", "tok"), ("CLAUDE_JOB_DIR", "job")],
    );
    #[cfg(unix)]
    let (cmd, _fifo) = {
        let mut cmd = cmd;
        let path = std::env::temp_dir().join(format!("orca-veto-fifo-{}", std::process::id()));
        let _ = std::fs::remove_file(&path);
        assert!(Command::new("mkfifo").arg(&path).status().unwrap().success());
        cmd.env("ORCA_AGENT_HOOK_ENDPOINT", &path);
        struct Remove(std::path::PathBuf);
        impl Drop for Remove { fn drop(&mut self) { let _ = std::fs::remove_file(&self.0); } }
        (cmd, Remove(path))
    };
    let run = run_hook(cmd, b"", false, Duration::from_secs(5));
    run.write.unwrap();
    assert_eq!((run.code, run.stdout.as_slice()), (Some(0), b"{}\r\n".as_slice()));
    assert!(run.elapsed < Duration::from_secs(4), "vetoed claude stalled for {:?}", run.elapsed);
    assert!(server.join().is_empty());
}

#[cfg(unix)]
#[test]
fn post_does_not_start_after_limit_during_late_report() {
    // Harm: starting a new post during the 200 ms late-report window lets an expired event land after the next one.
    let stalled = TcpListener::bind("127.0.0.1:0").unwrap();
    let stalled_addr = stalled.local_addr().unwrap();
    let stalled_port = stalled_addr.port().to_string();
    let mut held = Vec::new();
    while held.len() < 256 {
        match TcpStream::connect_timeout(&stalled_addr, Duration::from_millis(20)) {
            Ok(s) => held.push(s),
            Err(_) => break,
        }
    }

    fn delay_first(req: &str) -> Duration {
        if req.contains("payload=%5B1%5D") { Duration::from_millis(250) } else { Duration::ZERO }
    }
    let server = spawn_listener(None, Duration::from_secs(3), delay_first);
    let path = std::env::temp_dir().join(format!("orca-late-post-fifo-{}", std::process::id()));
    let _ = std::fs::remove_file(&path);
    assert!(Command::new("mkfifo").arg(&path).status().unwrap().success());
    struct Remove(std::path::PathBuf);
    impl Drop for Remove { fn drop(&mut self) { let _ = std::fs::remove_file(&self.0); } }
    let _fifo = Remove(path.clone());

    let mut fifo_rw = std::fs::OpenOptions::new().read(true).write(true).open(&path).unwrap();
    let endpoint_body = format!("set ORCA_AGENT_HOOK_PORT={}\r\nset ORCA_AGENT_HOOK_TOKEN=tok\r\n", server.port);
    let releaser = thread::spawn(move || {
        thread::sleep(Duration::from_millis(780));
        let _ = fifo_rw.write_all(endpoint_body.as_bytes());
        let _ = fifo_rw.flush();
    });

    let args = ["post", "jcode", "700", JCODE_ARGS[0], JCODE_ARGS[1]];
    let first = run_hook(
        hook_cmd(
            &args,
            &[("ORCA_AGENT_HOOK_PORT", &stalled_port), ("ORCA_AGENT_HOOK_TOKEN", "tok"),
              ("ORCA_AGENT_HOOK_ENDPOINT", path.to_str().unwrap()), ("ORCA_PANE_KEY", "p"),
              ("JCODE_HOOK_PAYLOAD", "[1]"), ("JCODE_HOOK_EVENT", "pre_tool")],
        ),
        b"",
        true,
        Duration::from_secs(2),
    );
    first.write.unwrap();
    assert_eq!(first.code, Some(17));

    let second = run_hook(
        hook_cmd(
            &args,
            &[("ORCA_AGENT_HOOK_PORT", &server.port), ("ORCA_AGENT_HOOK_TOKEN", "tok"),
              ("ORCA_PANE_KEY", "p"), ("JCODE_HOOK_PAYLOAD", "[2]"), ("JCODE_HOOK_EVENT", "pre_tool")],
        ),
        b"",
        true,
        Duration::from_secs(2),
    );
    second.write.unwrap();
    assert_eq!(second.code, Some(17));

    let _ = releaser.join();
    drop((held, stalled));
    let reqs = server.finish();
    assert_eq!(reqs.len(), 1, "expired event started a post after the limit: {reqs:?}");
    assert!(reqs[0].starts_with("POST /hook/jcode HTTP/1.1\r\n") && reqs[0].contains("payload=%5B2%5D"));
}

#[test]
fn post_skips_stdin_without_token_and_reports_bounded_cutoff() {
    let server = spawn_listener(Some(1), Duration::from_millis(250), no_delay);
    let run = run_hook(
        hook_cmd(&["post", "codex", "6000"], &[("ORCA_AGENT_HOOK_PORT", &server.port)]),
        b"", false, Duration::from_secs(5),
    );
    run.write.unwrap();
    assert_eq!(run.code, Some(0));
    assert!(run.elapsed < Duration::from_secs(3), "missing-token post stalled for {:?}", run.elapsed);
    assert!(server.join().is_empty());

    let server = spawn_listener(Some(1), Duration::from_secs(5), no_delay);
    let envs = [("ORCA_AGENT_HOOK_PORT", server.port.as_str()), ("ORCA_AGENT_HOOK_TOKEN", "secret")];
    let run = run_hook(hook_cmd(&["post", "codex", "700"], &envs), b"{\"half\":", false, Duration::from_secs(5));
    assert_written_or_cut_off(&run);
    assert_eq!(run.code, Some(17));
    assert!(run.elapsed < Duration::from_secs(4), "bounded cutoff stalled for {:?}", run.elapsed);
    let reqs = server.join();
    assert_eq!(reqs.len(), 1);
    assert!(reqs[0].starts_with("POST /hook-late HTTP/1.1\r\n"));
    assert!(reqs[0].contains("X-Orca-Agent-Hook-Token: secret\r\n"));
    assert!(reqs[0].ends_with("\r\n\r\nagent=codex&stage=input"));
}

#[test]
fn claude_uses_custom_hook_path_and_keeps_identity_and_late_reports_intact() {
    let custom = "/hook/custom/claude/work-claude";
    let payload = br#"{"hook_event_name":"Stop"}"#;

    // Direct claude helper uses ORCA_CUSTOM_HOOK_PATH and still refills scrubbed pane identity.
    let server = spawn_listener(Some(1), Duration::from_secs(5), no_delay);
    let run = run_hook(
        hook_cmd(
            &["claude"],
            &[
                ("ORCA_AGENT_PANE", "pane-alias"),
                ("ORCA_AGENT_LAUNCH", "launch-alias"),
                ("ORCA_AGENT_HOOK_PORT", &server.port),
                ("ORCA_AGENT_HOOK_TOKEN", "tok"),
                ("ORCA_CUSTOM_HOOK_PATH", custom),
            ],
        ),
        payload,
        true,
        Duration::from_secs(5),
    );
    run.write.unwrap();
    assert_eq!((run.code, run.stdout.as_slice()), (Some(0), b"{}\r\n".as_slice()));
    let reqs = server.join();
    assert_eq!(reqs.len(), 1);
    assert!(reqs[0].starts_with(&format!("POST {custom} HTTP/1.1\r\n")), "got: {}", reqs[0]);
    assert!(reqs[0].contains("paneKey=pane-alias&") && reqs[0].contains("launchToken=launch-alias&"));

    // `post claude` follows the same rule, while unset and empty fall back to /hook/claude.
    for (custom_env, expected_path) in [
        (Some(custom), custom),
        (None, "/hook/claude"),
        (Some(""), "/hook/claude"),
    ] {
        let server = spawn_listener(Some(1), Duration::from_secs(5), no_delay);
        let mut envs = vec![
            ("ORCA_PANE_KEY", "pane-1"),
            ("ORCA_AGENT_HOOK_PORT", server.port.as_str()),
            ("ORCA_AGENT_HOOK_TOKEN", "tok"),
        ];
        if let Some(value) = custom_env {
            envs.push(("ORCA_CUSTOM_HOOK_PATH", value));
        }
        let run = run_hook(hook_cmd(&["post", "claude", "4000"], &envs), payload, true, Duration::from_secs(5));
        run.write.unwrap();
        assert_eq!(run.code, Some(17));
        let reqs = server.join();
        assert_eq!(reqs.len(), 1);
        assert!(reqs[0].starts_with(&format!("POST {expected_path} HTTP/1.1\r\n")), "got: {}", reqs[0]);
    }

    // Bad values cannot alter the HTTP request line; they fall back to /hook/claude.
    for bad in [
        "/hook/custom/claude/x HTTP/1.1\r\nX-Injected: 1",
        "/hook/custom/claude/has space",
        "relative/path",
        "//evil.test/hook",
    ] {
        let server = spawn_listener(Some(1), Duration::from_secs(5), no_delay);
        let envs = [
            ("ORCA_PANE_KEY", "pane-1"),
            ("ORCA_AGENT_HOOK_PORT", server.port.as_str()),
            ("ORCA_AGENT_HOOK_TOKEN", "tok"),
            ("ORCA_CUSTOM_HOOK_PATH", bad),
        ];
        let run = run_hook(hook_cmd(&["claude"], &envs), payload, true, Duration::from_secs(5));
        run.write.unwrap();
        assert_eq!(run.code, Some(0));
        let reqs = server.join();
        assert_eq!(reqs.len(), 1);
        assert!(reqs[0].starts_with("POST /hook/claude HTTP/1.1\r\n"), "bad={bad:?}, got: {}", reqs[0]);
        assert!(!reqs[0].contains("X-Injected:"), "injected header survived: {}", reqs[0]);
    }

    // Non-claude sources ignore ORCA_CUSTOM_HOOK_PATH.
    let server = spawn_listener(Some(1), Duration::from_secs(5), no_delay);
    let envs = [
        ("ORCA_PANE_KEY", "pane-1"),
        ("ORCA_AGENT_HOOK_PORT", server.port.as_str()),
        ("ORCA_AGENT_HOOK_TOKEN", "tok"),
        ("ORCA_CUSTOM_HOOK_PATH", custom),
    ];
    let run = run_hook(hook_cmd(&["post", "codex", "4000"], &envs), payload, true, Duration::from_secs(5));
    run.write.unwrap();
    assert_eq!(run.code, Some(17));
    let reqs = server.join();
    assert_eq!(reqs.len(), 1);
    assert!(reqs[0].starts_with("POST /hook/codex HTTP/1.1\r\n"), "got: {}", reqs[0]);

    let server = spawn_listener(Some(1), Duration::from_secs(5), no_delay);
    let envs = [
        ("ORCA_PANE_KEY", "pane-1"),
        ("ORCA_AGENT_HOOK_PORT", server.port.as_str()),
        ("ORCA_AGENT_HOOK_TOKEN", "tok"),
        ("ORCA_ANTIGRAVITY_EVENT", "Stop"),
        ("ORCA_CUSTOM_HOOK_PATH", custom),
    ];
    let run = run_hook(hook_cmd(&["antigravity"], &envs), payload, true, Duration::from_secs(5));
    run.write.unwrap();
    assert_eq!(run.code, Some(17));
    let reqs = server.join();
    assert_eq!(reqs.len(), 1);
    assert!(reqs[0].starts_with("POST /hook/antigravity HTTP/1.1\r\n"), "got: {}", reqs[0]);

    // Late reports for a custom Claude agent still report canonical agent=claude to /hook-late.
    let server = spawn_listener(Some(1), Duration::from_secs(5), no_delay);
    let envs = [
        ("ORCA_PANE_KEY", "pane-1"),
        ("ORCA_AGENT_HOOK_PORT", server.port.as_str()),
        ("ORCA_AGENT_HOOK_TOKEN", "tok"),
        ("ORCA_CUSTOM_HOOK_PATH", custom),
    ];
    let run = run_hook(hook_cmd(&["post", "claude", "700"], &envs), b"{\"half\":", false, Duration::from_secs(5));
    assert_written_or_cut_off(&run);
    assert_eq!(run.code, Some(17));
    let reqs = server.join();
    assert_eq!(reqs.len(), 1);
    assert!(reqs[0].starts_with("POST /hook-late HTTP/1.1\r\n"));
    assert!(reqs[0].ends_with("\r\n\r\nagent=claude&stage=input"));
}
