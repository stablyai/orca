#[cfg(unix)]
mod unix_tests {
    use serde_json::{json, Value};
    use std::fs;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::os::unix::net::UnixStream;
    use std::path::PathBuf;
    use std::process::{Child, Command, Stdio};
    use std::thread;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .subsec_nanos();
        // Keep Unix socket path well under macOS SUN_LEN (104 bytes).
        let dir = PathBuf::from(format!("/tmp/oth-{label}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn wait_for_file(path: &PathBuf, timeout: Duration) -> String {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if let Ok(contents) = fs::read_to_string(path) {
                if !contents.is_empty() {
                    return contents;
                }
            }
            thread::sleep(Duration::from_millis(20));
        }
        panic!("Timed out waiting for file {}", path.display());
    }

    fn send_json(stream: &mut UnixStream, msg: &Value) {
        let mut bytes = serde_json::to_vec(msg).unwrap();
        bytes.push(b'\n');
        stream.write_all(&bytes).unwrap();
        stream.flush().unwrap();
    }

    fn read_json_line(reader: &mut BufReader<UnixStream>) -> Value {
        let mut line = String::new();
        reader.read_line(&mut line).expect("read json line");
        serde_json::from_str(line.trim()).expect("parse json line")
    }

    fn read_binary_frame(stream: &mut UnixStream) -> (u8, Value, Option<String>) {
        let mut hdr = [0u8; 5];
        stream.read_exact(&mut hdr).expect("read frame header");
        let kind = hdr[0];
        let body_len = u32::from_be_bytes(hdr[1..5].try_into().unwrap()) as usize;
        let mut body = vec![0u8; body_len];
        stream.read_exact(&mut body).expect("read frame body");
        if kind == 2 {
            let meta_len = u16::from_be_bytes(body[0..2].try_into().unwrap()) as usize;
            let meta: Value = serde_json::from_slice(&body[2..2 + meta_len]).unwrap();
            let data = String::from_utf8(body[2 + meta_len..].to_vec()).unwrap();
            (kind, meta, Some(data))
        } else {
            let ev: Value = serde_json::from_slice(&body).unwrap();
            (kind, ev, None)
        }
    }

    struct GuardChild(Child);
    impl Drop for GuardChild {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    #[test]
    fn daemon_protocol_v66_pty_lifecycle_binary_v1_and_occupied_exit_20() {
        let dir = unique_temp_dir("v66");
        let sock = dir.join("daemon-v66.sock");
        let tok_path = dir.join("daemon-v66.token");
        let pid_path = dir.join("daemon-v66.pid");

        let mut daemon = GuardChild(
            Command::new(env!("CARGO_BIN_EXE_orca-terminal-host"))
                .args([
                    "--socket",
                    sock.to_str().unwrap(),
                    "--token",
                    tok_path.to_str().unwrap(),
                    "--pid-record",
                    pid_path.to_str().unwrap(),
                    "--launch-nonce",
                    "test-nonce-1",
                    "--app-version",
                    "1.4.test",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .expect("spawn orca-terminal-host"),
        );

        let token = wait_for_file(&tok_path, Duration::from_secs(5));
        let pid_json: Value =
            serde_json::from_str(&wait_for_file(&pid_path, Duration::from_secs(5))).unwrap();
        assert_eq!(pid_json["launchNonce"], "test-nonce-1");
        assert_eq!(pid_json["appVersion"], "1.4.test");

        // Second daemon on the same socket must exit with code 20 (DAEMON_EXIT_ENDPOINT_OCCUPIED).
        let second_status = Command::new(env!("CARGO_BIN_EXE_orca-terminal-host"))
            .args([
                "--socket",
                sock.to_str().unwrap(),
                "--token",
                dir.join("second.token").to_str().unwrap(),
            ])
            .status()
            .expect("spawn duplicate daemon");
        assert_eq!(second_status.code(), Some(20));

        // 1. Connect control socket
        let mut ctrl_w = UnixStream::connect(&sock).expect("connect control");
        let mut ctrl_r = BufReader::new(ctrl_w.try_clone().unwrap());
        send_json(
            &mut ctrl_w,
            &json!({
                "type": "hello",
                "version": 66,
                "token": token,
                "clientId": "client-1",
                "role": "control"
            }),
        );
        let hello_ctrl = read_json_line(&mut ctrl_r);
        assert_eq!(hello_ctrl["ok"], true);
        assert_eq!(hello_ctrl["visibleProjectionSnapshots"], true);
        assert_eq!(hello_ctrl["daemonIdentity"]["launchNonce"], "test-nonce-1");

        // 2. Connect stream socket with binary-v1 framing
        let mut stream_s = UnixStream::connect(&sock).expect("connect stream");
        stream_s
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        send_json(
            &mut stream_s,
            &json!({
                "type": "hello",
                "version": 66,
                "token": token,
                "clientId": "client-1",
                "role": "stream",
                "streamFraming": "binary-v1"
            }),
        );
        let mut stream_hello_buf = Vec::new();
        loop {
            let mut b = [0u8; 1];
            stream_s.read_exact(&mut b).unwrap();
            stream_hello_buf.push(b[0]);
            if b[0] == b'\n' {
                break;
            }
        }
        let hello_stream: Value = serde_json::from_slice(&stream_hello_buf).unwrap();
        assert_eq!(hello_stream["ok"], true);
        assert_eq!(hello_stream["streamFraming"], "binary-v1");

        // 3. Ping + createOrAttach (real POSIX PTY)
        send_json(&mut ctrl_w, &json!({ "id": "1", "type": "ping" }));
        assert_eq!(read_json_line(&mut ctrl_r)["ok"], true);

        send_json(
            &mut ctrl_w,
            &json!({
                "id": "2",
                "type": "createOrAttach",
                "payload": {
                    "sessionId": "s1",
                    "cols": 80,
                    "rows": 24,
                    "shellOverride": "/bin/sh",
                    "cwd": dir.to_str().unwrap()
                }
            }),
        );
        let create_resp = read_json_line(&mut ctrl_r);
        assert_eq!(create_resp["ok"], true);
        assert_eq!(create_resp["payload"]["isNew"], true);
        assert!(create_resp["payload"]["pid"].as_u64().is_some());

        // 4. Write command + verify binary-v1 DATA_FRAME delivery
        send_json(
            &mut ctrl_w,
            &json!({
                "id": "notify_w1",
                "type": "write",
                "payload": {
                    "sessionId": "s1",
                    "data": "printf '\\033]7;file://localhost/tmp/rust-pty\\007\\033[32m%s%s\\033[0m\\n' ORCA_RUST _OK\n"
                }
            }),
        );

        let mut collected = String::new();
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && !collected.contains("ORCA_RUST_OK") {
            let (kind, meta, data) = read_binary_frame(&mut stream_s);
            if kind == 2 && meta["sessionId"] == "s1" {
                if let Some(chunk) = data {
                    collected.push_str(&chunk);
                }
            }
        }
        assert!(
            collected.contains("ORCA_RUST_OK"),
            "expected ORCA_RUST_OK in binary-v1 stream, got: {collected:?}"
        );

        // 5. Reattach (isNew=false) and verify VT snapshot + OSC 7 CWD
        send_json(
            &mut ctrl_w,
            &json!({
                "id": "3",
                "type": "createOrAttach",
                "payload": { "sessionId": "s1", "cols": 80, "rows": 24 }
            }),
        );
        let reattach = read_json_line(&mut ctrl_r);
        assert_eq!(reattach["ok"], true);
        assert_eq!(reattach["payload"]["isNew"], false);
        assert_eq!(reattach["payload"]["snapshot"]["cwd"], "/tmp/rust-pty");
        assert!(reattach["payload"]["snapshot"]["snapshotAnsi"]
            .as_str()
            .unwrap()
            .contains("ORCA_RUST_OK"));

        // 6. Resize + getSize + listSessions + kill + shutdownIfIdle
        send_json(
            &mut ctrl_w,
            &json!({ "id": "4", "type": "resize", "payload": { "sessionId": "s1", "cols": 100, "rows": 30 } }),
        );
        assert_eq!(read_json_line(&mut ctrl_r)["ok"], true);

        send_json(
            &mut ctrl_w,
            &json!({ "id": "5", "type": "getSize", "payload": { "sessionId": "s1" } }),
        );
        let size = read_json_line(&mut ctrl_r);
        assert_eq!(size["payload"]["size"]["cols"], 100);
        assert_eq!(size["payload"]["size"]["rows"], 30);

        send_json(&mut ctrl_w, &json!({ "id": "6", "type": "listSessions" }));
        let list = read_json_line(&mut ctrl_r);
        assert_eq!(list["payload"]["sessions"].as_array().unwrap().len(), 1);

        // Visible projection snapshot + foreground process inspection + pause/resume + takePendingOutput
        send_json(
            &mut ctrl_w,
            &json!({ "id": "6b", "type": "getSnapshot", "payload": { "sessionId": "s1", "visibleProjection": true } }),
        );
        let proj = read_json_line(&mut ctrl_r);
        assert_eq!(proj["ok"], true);
        assert!(proj["payload"]["snapshot"]["visibleProjection"]["lines"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l.as_str().unwrap_or("").contains("ORCA_RUST_OK")));

        send_json(
            &mut ctrl_w,
            &json!({ "id": "6c", "type": "confirmShellForeground", "payload": { "sessionId": "s1" } }),
        );
        let fg = read_json_line(&mut ctrl_r);
        assert_eq!(fg["payload"]["confirmed"], true);

        send_json(
            &mut ctrl_w,
            &json!({ "id": "6c2", "type": "getForegroundProcess", "payload": { "sessionId": "s1" } }),
        );
        let fg_name = read_json_line(&mut ctrl_r);
        assert!(fg_name["payload"]["foregroundProcess"].is_string());

        send_json(
            &mut ctrl_w,
            &json!({ "id": "6c3", "type": "inspectProcess", "payload": { "sessionId": "s1" } }),
        );
        let insp = read_json_line(&mut ctrl_r);
        assert_eq!(insp["payload"]["verdict"], "confirmed");
        assert!(insp["payload"]["foregroundProcess"].is_string());

        send_json(
            &mut ctrl_w,
            &json!({ "id": "6d", "type": "takePendingOutput", "payload": { "sessionId": "s1", "includeSnapshot": true } }),
        );
        let pending = read_json_line(&mut ctrl_r);
        assert_eq!(pending["ok"], true);
        assert!(pending["payload"]["drainedRecords"].is_array());
        assert!(pending["payload"]["snapshot"].is_object());

        send_json(
            &mut ctrl_w,
            &json!({ "id": "notify_p1", "type": "pausePty", "payload": { "sessionId": "s1" } }),
        );
        send_json(
            &mut ctrl_w,
            &json!({ "id": "notify_r1", "type": "resumePty", "payload": { "sessionId": "s1" } }),
        );

        send_json(
            &mut ctrl_w,
            &json!({ "id": "7", "type": "kill", "payload": { "sessionId": "s1" } }),
        );
        assert_eq!(read_json_line(&mut ctrl_r)["payload"]["killed"], true);

        send_json(&mut ctrl_w, &json!({ "id": "8", "type": "shutdownIfIdle" }));
        let idle = read_json_line(&mut ctrl_r);
        assert_eq!(idle["payload"]["retiring"], true);

        let status = daemon.0.wait().expect("wait daemon exit");
        assert!(status.success());
        let _ = fs::remove_dir_all(&dir);
    }
}
