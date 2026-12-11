use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

#[test]
fn codebuddy_posts_complete_json_while_stdin_is_open() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        listener.set_nonblocking(true).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(8);
        let mut stream = loop {
            match listener.accept() {
                Ok((stream, _)) => break stream,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    if std::time::Instant::now() >= deadline {
                        return;
                    }
                    thread::sleep(Duration::from_millis(10));
                }
                Err(error) => panic!("{error}"),
            }
        };
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut reader = BufReader::new(&mut stream);
        let mut request = String::new();
        reader.read_line(&mut request).unwrap();
        let mut length = None;
        loop {
            let mut line = String::new();
            assert_ne!(reader.read_line(&mut line).unwrap(), 0);
            if line == "\r\n" {
                break;
            }
            if let Some(value) = line.strip_prefix("Content-Length: ") {
                length = Some(value.trim().parse().unwrap());
            }
        }
        let mut body = vec![0; length.unwrap()];
        reader.read_exact(&mut body).unwrap();
        stream
            .write_all(b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n")
            .unwrap();
        sender
            .send((request, String::from_utf8(body).unwrap()))
            .unwrap();
    });

    let mut child = Command::new(env!("CARGO_BIN_EXE_orca-agent-hook"))
        .arg("codebuddy")
        .env_remove("ORCA_AGENT_HOOK_ENDPOINT")
        .env_remove("CLAUDE_JOB_DIR")
        .env("ORCA_AGENT_HOOK_PORT", port.to_string())
        .env("ORCA_AGENT_HOOK_TOKEN", "fixture")
        .env("ORCA_PANE_KEY", "fixture")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    input
        .write_all(br#"{"hook_event_name":"UserPromptSubmit""#)
        .unwrap();
    input.write_all(b"}").unwrap();
    let request = receiver.recv_timeout(Duration::from_secs(8));
    // Keep the writer alive until the loopback listener sees the event.
    drop(input);
    assert_eq!(child.wait().unwrap().code(), Some(17));
    let (request, body) = request.expect("the hook must report without waiting for stdin EOF");
    assert_eq!(request, "POST /hook/codebuddy HTTP/1.1\r\n");
    assert!(body.contains("payload=%7B%22hook_event_name%22%3A%22UserPromptSubmit%22%7D"));
}
