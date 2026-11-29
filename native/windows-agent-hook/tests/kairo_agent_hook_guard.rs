//! Exercises the packaged executable's own KAIRO_AGENT_HOOK ownership guard.
//!
//! The Windows wrapper is generated elsewhere; this test proves the binary a stale settings
//! file can still start never posts unless Kairo supplied the exact value.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const BIN: &str = env!("CARGO_BIN_EXE_orca-agent-hook");
const TOKEN: &str = "guard-test-token";

fn listener() -> TcpListener {
    TcpListener::bind(("127.0.0.1", 0)).expect("bind loopback listener")
}

fn command(port: u16) -> Command {
    let mut command = Command::new(BIN);
    command
        .arg("claude")
        .env("ORCA_AGENT_HOOK_PORT", port.to_string())
        .env("ORCA_AGENT_HOOK_TOKEN", TOKEN)
        .env("ORCA_PANE_KEY", "guard-pane")
        .env_remove("ORCA_AGENT_HOOK_ENDPOINT")
        .stdin(Stdio::null())
        .stdout(Stdio::null());
    command
}

fn accept_after(listener: &TcpListener, timeout: Duration) -> Option<TcpStream> {
    listener.set_nonblocking(true).ok()?;
    let deadline = Instant::now() + timeout;
    loop {
        match listener.accept() {
            Ok((stream, _)) => return Some(stream),
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                if Instant::now() >= deadline {
                    return None;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => return None,
        }
    }
}

/// Reads through the full form body using the request's Content-Length.
fn read_request(stream: &mut TcpStream) -> Vec<u8> {
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .expect("set read timeout");
    let mut received = Vec::new();
    let mut buffer = [0_u8; 4096];
    loop {
        let count = stream.read(&mut buffer).expect("read hook request");
        if count == 0 {
            return received;
        }
        received.extend_from_slice(&buffer[..count]);
        let Some(header_end) = received.windows(4).position(|window| window == b"\r\n\r\n") else {
            continue;
        };
        let headers = String::from_utf8_lossy(&received[..header_end]);
        let content_length = headers
            .lines()
            .find_map(|line| {
                line.strip_prefix("Content-Length: ")
                    .and_then(|value| value.parse::<usize>().ok())
            })
            .unwrap_or(0);
        if received.len() >= header_end + 4 + content_length {
            return received;
        }
    }
}

#[test]
fn rejects_missing_empty_and_incorrect_kairo_agent_hook_values() {
    for value in [None, Some(""), Some("0"), Some("true"), Some("1 ")] {
        let listener = listener();
        let port = listener.local_addr().expect("listener address").port();
        let mut command = command(port);
        match value {
            Some(value) => {
                command.env("KAIRO_AGENT_HOOK", value);
            }
            None => {
                command.env_remove("KAIRO_AGENT_HOOK");
            }
        }

        let status = command.status().expect("run hook executable");
        assert!(
            status.success(),
            "hook must never fail the agent: {value:?}"
        );

        // A missing guard would leave a completed loopback connection queued here.
        listener
            .set_nonblocking(true)
            .expect("nonblocking listener");
        assert!(
            listener.accept().is_err(),
            "hook posted with KAIRO_AGENT_HOOK={value:?}"
        );
    }
}

#[test]
fn permits_a_valid_kairo_session_and_preserves_the_wire_contract() {
    let listener = listener();
    let port = listener.local_addr().expect("listener address").port();
    let mut child = command(port)
        .env("KAIRO_AGENT_HOOK", "1")
        .spawn()
        .expect("spawn hook executable");

    let mut stream = accept_after(&listener, Duration::from_secs(2))
        .expect("a Kairo session should reach the listener");
    let request = String::from_utf8_lossy(&read_request(&mut stream)).into_owned();
    stream
        .write_all(b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        .expect("answer hook");

    assert!(child.wait().expect("wait hook").success());
    assert!(request.starts_with("POST /hook/claude HTTP/1.1\r\n"));
    assert!(request.contains(&format!("X-Orca-Agent-Hook-Token: {TOKEN}\r\n")));
    assert!(request.contains("paneKey=guard-pane"));
}
