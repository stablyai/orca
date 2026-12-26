//! Binary pipe/loopback checks for regressions that break an agent's pipe, drop Cursor/Jcode
//! events, or let vetoed/cut-off runs stall or send false late reports.

use std::io::{self, Read, Write};
use std::net::TcpListener;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const BIN: &str = env!("CARGO_BIN_EXE_orca-agent-hook");

fn hook_cmd(args: &[&str], envs: &[(&str, &str)]) -> Command {
    let mut cmd = Command::new(BIN);
    for (key, _) in std::env::vars_os() {
        let k = key.to_string_lossy();
        if ["ORCA_", "CLAUDE_", "CODEBUDDY_", "GROK_", "DEVIN_", "JCODE_"]
            .iter()
            .any(|p| k.starts_with(p))
        {
            cmd.env_remove(key);
        }
    }
    cmd.args(args).envs(envs.iter().copied()).stdin(Stdio::piped());
    cmd
}

fn request_complete(buf: &[u8]) -> bool {
    let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") else { return false };
    let length = String::from_utf8_lossy(&buf[..end])
        .lines()
        .find_map(|l| l.split_once(':').filter(|(n, _)| n.eq_ignore_ascii_case("content-length")))
        .and_then(|(_, v)| v.trim().parse::<usize>().ok())
        .unwrap_or(0);
    buf.len() >= end + 4 + length
}

/// Bounded listener so a missing report fails at `wait` instead of hanging the test.
fn spawn_listener(expected: usize, wait: Duration) -> (String, thread::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port().to_string();
    listener.set_nonblocking(true).unwrap();
    let handle = thread::spawn(move || {
        let deadline = Instant::now() + wait;
        let mut requests = Vec::new();
        while Instant::now() < deadline && requests.len() < expected {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
                    let (mut buf, mut tmp) = (Vec::new(), [0u8; 4096]);
                    while let Ok(n) = stream.read(&mut tmp) {
                        if n == 0 { break; }
                        buf.extend_from_slice(&tmp[..n]);
                        if request_complete(&buf) { break; }
                    }
                    let _ = stream.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
                    requests.push(String::from_utf8_lossy(&buf).into_owned());
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => thread::sleep(Duration::from_millis(10)),
                Err(_) => break,
            }
        }
        requests
    });
    (port, handle)
}

#[test]
fn post_drains_oversized_stdin_without_breaking_pipe_and_keeps_env_payload() {
    // Harm: breaking the pipe fails the agent's write, drops Jcode's payload=ENV_VAR event, and
    // misclassifying completed oversize input as cut off burns the two-day telemetry window.
    let (port, server) = spawn_listener(1, Duration::from_secs(3));
    let mut child = hook_cmd(
        &["post", "jcode", "4000", "payload=JCODE_HOOK_PAYLOAD", "hook_event_name=JCODE_HOOK_EVENT"],
        &[("ORCA_AGENT_HOOK_PORT", &port), ("ORCA_AGENT_HOOK_TOKEN", "tok"), ("ORCA_PANE_KEY", "p"),
          ("JCODE_HOOK_PAYLOAD", r#"{"a":1}"#), ("JCODE_HOOK_EVENT", "pre_tool")],
    ).spawn().unwrap();
    let chunk = vec![b'x'; 64 * 1024];
    {
        let mut stdin = child.stdin.take().unwrap();
        for _ in 0..32 { stdin.write_all(&chunk).expect("jcode pipe broke before EOF"); }
    }
    assert_eq!(child.wait().unwrap().code(), Some(17));
    let reqs = server.join().unwrap();
    assert_eq!(reqs.len(), 1);
    assert!(reqs[0].starts_with("POST /hook/jcode HTTP/1.1\r\n"));
    assert!(reqs[0].contains("hook_event_name=pre_tool") && reqs[0].contains("payload=%7B%22a%22%3A1%7D"));

    let (port, server) = spawn_listener(1, Duration::from_millis(400));
    let mut child = hook_cmd(
        &["post", "codex", "4000"],
        &[("ORCA_AGENT_HOOK_PORT", &port), ("ORCA_AGENT_HOOK_TOKEN", "tok")],
    ).spawn().unwrap();
    {
        let mut stdin = child.stdin.take().unwrap();
        stdin.write_all(b"{").unwrap();
        for _ in 0..32 { stdin.write_all(&chunk).expect("oversize stdin pipe broke before EOF"); }
        stdin.write_all(b"}").unwrap();
    }
    assert_eq!(child.wait().unwrap().code(), Some(17));
    assert!(server.join().unwrap().is_empty(), "oversize input with EOF is dropped, not cut off");
}

#[test]
fn post_accepts_bom_prefixed_json_on_held_open_pipe_verbatim() {
    // Harm: Cursor on Windows prepends UTF-8 BOMs on an open pipe; missing completion drops the event.
    let (port, server) = spawn_listener(1, Duration::from_secs(2));
    let start = Instant::now();
    let mut child = hook_cmd(
        &["post", "cursor", "1500"],
        &[("ORCA_AGENT_HOOK_PORT", &port), ("ORCA_AGENT_HOOK_TOKEN", "tok")],
    ).spawn().unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(b"\xEF\xBB\xBF\xEF\xBB\xBF{}").unwrap();
    stdin.flush().unwrap();
    assert_eq!(child.wait().unwrap().code(), Some(17));
    drop(stdin);
    assert!(start.elapsed() < Duration::from_millis(900));
    let reqs = server.join().unwrap();
    assert_eq!(reqs.len(), 1);
    assert!(reqs[0].starts_with("POST /hook/cursor HTTP/1.1\r\n"));
    assert!(reqs[0].contains("payload=%EF%BB%BF%EF%BB%BF%7B%7D"));
}

#[test]
fn vetoed_claude_replies_without_opening_endpoint_or_reporting() {
    // Harm: background Claude stalling on an endpoint file hangs 8 s and sends false claude/files telemetry.
    let (port, server) = spawn_listener(1, Duration::from_millis(400));
    let mut cmd = hook_cmd(
        &["claude"],
        &[("ORCA_PANE_KEY", "p"), ("ORCA_AGENT_HOOK_PORT", &port),
          ("ORCA_AGENT_HOOK_TOKEN", "tok"), ("CLAUDE_JOB_DIR", "job")],
    );
    cmd.stdout(Stdio::piped());
    #[cfg(unix)]
    let _fifo = {
        let path = std::env::temp_dir().join(format!("orca-veto-fifo-{}", std::process::id()));
        let _ = std::fs::remove_file(&path);
        assert!(Command::new("mkfifo").arg(&path).status().unwrap().success());
        cmd.env("ORCA_AGENT_HOOK_ENDPOINT", &path);
        struct Remove(std::path::PathBuf);
        impl Drop for Remove { fn drop(&mut self) { let _ = std::fs::remove_file(&self.0); } }
        Remove(path)
    };
    let start = Instant::now();
    let mut child = cmd.spawn().unwrap();
    let _stdin = child.stdin.take();
    let out = child.wait_with_output().unwrap();
    assert_eq!((out.status.code(), out.stdout.as_slice()), (Some(0), b"{}\r\n".as_slice()));
    assert!(start.elapsed() < Duration::from_secs(1));
    assert!(server.join().unwrap().is_empty());
}

#[test]
fn post_skips_stdin_without_token_and_reports_bounded_cutoff() {
    let (port, server) = spawn_listener(1, Duration::from_millis(250));
    let start = Instant::now();
    let mut child = hook_cmd(&["post", "codex", "4000"], &[("ORCA_AGENT_HOOK_PORT", &port)])
        .spawn().unwrap();
    let _stdin = child.stdin.take();
    assert_eq!(child.wait().unwrap().code(), Some(0));
    assert!(start.elapsed() < Duration::from_secs(1) && server.join().unwrap().is_empty());

    let (port, server) = spawn_listener(1, Duration::from_secs(2));
    let start = Instant::now();
    let mut child = hook_cmd(
        &["post", "codex", "700"],
        &[("ORCA_AGENT_HOOK_PORT", &port), ("ORCA_AGENT_HOOK_TOKEN", "secret")],
    ).spawn().unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(b"{\"half\":").unwrap();
    stdin.flush().unwrap();
    assert_eq!(child.wait().unwrap().code(), Some(17));
    drop(stdin);
    assert!(start.elapsed() < Duration::from_millis(1200));
    let reqs = server.join().unwrap();
    assert_eq!(reqs.len(), 1);
    assert!(reqs[0].starts_with("POST /hook-late HTTP/1.1\r\n"));
    assert!(reqs[0].contains("X-Orca-Agent-Hook-Token: secret\r\n"));
    assert!(reqs[0].ends_with("\r\n\r\nagent=codex&stage=input"));
}
