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
                "version": 67,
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
                "version": 67,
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

        // 3. Health RPCs + History seed transfer + createOrAttach
        send_json(&mut ctrl_w, &json!({ "id": "1", "type": "ping" }));
        assert_eq!(read_json_line(&mut ctrl_r)["payload"]["pong"], true);

        send_json(
            &mut ctrl_w,
            &json!({ "id": "1b", "type": "startHistorySeedTransfer" }),
        );
        let tid = read_json_line(&mut ctrl_r)["payload"]["transferId"]
            .as_str()
            .unwrap()
            .to_string();
        send_json(
            &mut ctrl_w,
            &json!({ "id": "1c", "type": "appendHistorySeedTransfer", "payload": { "transferId": tid, "index": 0, "data": "SEEDED_LINE\r\n" } }),
        );
        assert_eq!(read_json_line(&mut ctrl_r)["ok"], true);
        send_json(
            &mut ctrl_w,
            &json!({ "id": "1d", "type": "finishHistorySeedTransfer", "payload": { "transferId": tid } }),
        );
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
                    "cwd": dir.to_str().unwrap(),
                    "historySeedTransferId": tid
                }
            }),
        );
        let create_resp = read_json_line(&mut ctrl_r);
        assert_eq!(create_resp["ok"], true);
        assert_eq!(create_resp["payload"]["isNew"], true);
        assert_eq!(create_resp["payload"]["historySeeded"], true);
        let inc_id = create_resp["payload"]["incarnationId"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(create_resp["payload"]["pid"].as_u64().is_some());

        // 4. Write multibyte UTF-8 + OSC 7 + verify binary-v1 DATA_FRAME UTF-16 rawLength
        send_json(
            &mut ctrl_w,
            &json!({
                "id": "notify_w1",
                "type": "write",
                "payload": {
                    "sessionId": "s1",
                    "data": "printf '\\033]7;file://localhost/tmp/rust-pty\\007\\033[32m%s%s 🐳\\033[0m\\n' ORCA_RUST _OK\n"
                }
            }),
        );

        let mut collected = String::new();
        let mut prev_seq = 0u64;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline && !collected.contains("ORCA_RUST_OK") {
            let (kind, meta, data) = read_binary_frame(&mut stream_s);
            if kind == 2 && meta["sessionId"] == "s1" {
                if let Some(chunk) = data {
                    let seq = meta["payload"]["seq"].as_u64().unwrap();
                    let raw_len = meta["payload"]["rawLength"].as_u64().unwrap() as usize;
                    assert!(seq >= prev_seq);
                    assert_eq!(raw_len, chunk.encode_utf16().count());
                    prev_seq = seq;
                    collected.push_str(&chunk);
                }
            }
        }
        assert!(
            collected.contains("ORCA_RUST_OK"),
            "expected ORCA_RUST_OK in binary-v1 stream, got: {collected:?}"
        );

        // 5. Reattach (isNew=false) and verify VT snapshot + OSC 7 CWD + seeded line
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
        let snap_ansi = reattach["payload"]["snapshot"]["snapshotAnsi"]
            .as_str()
            .unwrap();
        assert!(snap_ansi.contains("SEEDED_LINE"));
        assert!(snap_ansi.contains("ORCA_RUST_OK"));

        // 6. Resize + getSize + listSessions + visibleProjection + process inspection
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
        assert!(proj["payload"]["snapshot"]["visibleProjection"]["tailRows"].is_array());

        send_json(
            &mut ctrl_w,
            &json!({ "id": "6c", "type": "confirmShellForeground", "payload": { "sessionId": "s1" } }),
        );
        assert_eq!(read_json_line(&mut ctrl_r)["payload"]["confirmed"], true);

        send_json(
            &mut ctrl_w,
            &json!({ "id": "6c2", "type": "getForegroundProcess", "payload": { "sessionId": "s1" } }),
        );
        assert!(read_json_line(&mut ctrl_r)["payload"]["foregroundProcess"].is_string());

        send_json(
            &mut ctrl_w,
            &json!({ "id": "6c3", "type": "inspectProcess", "payload": { "sessionId": "s1" } }),
        );
        let insp = read_json_line(&mut ctrl_r);
        assert_eq!(insp["payload"]["hasChildProcesses"], false);
        assert_eq!(insp["payload"]["idleShellProven"], true);
        assert_eq!(insp["payload"]["runningWork"], "unverifiable");

        send_json(
            &mut ctrl_w,
            &json!({ "id": "6c3b", "type": "cancelProcessInspection", "payload": { "requestId": "6c3" } }),
        );
        let cancel_insp = read_json_line(&mut ctrl_r);
        assert_eq!(cancel_insp["ok"], true);
        assert_eq!(cancel_insp["payload"], json!({}));

        send_json(
            &mut ctrl_w,
            &json!({ "id": "6c4", "type": "closeStartupQueryAuthority", "payload": { "sessionId": "s1" } }),
        );
        assert!(read_json_line(&mut ctrl_r)["payload"]["appliedSeq"]
            .as_u64()
            .is_some());

        send_json(
            &mut ctrl_w,
            &json!({ "id": "6d", "type": "takePendingOutput", "payload": { "sessionId": "s1", "includeSnapshot": true } }),
        );
        let pending = read_json_line(&mut ctrl_r);
        assert_eq!(pending["ok"], true);
        assert!(pending["payload"]["drainedRecords"].is_array());
        assert!(pending["payload"]["snapshot"].is_object());

        // 7. Fenced kill: missing inc -> unsupported; attached + requireUnattached -> attached;
        //    wrong incarnation -> refused/replaced; detach + right incarnation -> ended; repeat -> already_exited
        send_json(
            &mut ctrl_w,
            &json!({ "id": "7z", "type": "kill", "payload": { "sessionId": "s1", "requireUnattached": true } }),
        );
        let unsupported = read_json_line(&mut ctrl_r);
        assert_eq!(unsupported["payload"]["outcome"], "refused");
        assert_eq!(unsupported["payload"]["reason"], "unsupported");

        send_json(
            &mut ctrl_w,
            &json!({ "id": "7y", "type": "kill", "payload": { "sessionId": "s1", "expectedIncarnationId": inc_id, "requireUnattached": true } }),
        );
        let attached = read_json_line(&mut ctrl_r);
        assert_eq!(attached["payload"]["outcome"], "refused");
        assert_eq!(attached["payload"]["reason"], "attached");

        send_json(
            &mut ctrl_w,
            &json!({ "id": "7x", "type": "detach", "payload": { "sessionId": "s1" } }),
        );
        assert_eq!(read_json_line(&mut ctrl_r)["ok"], true);

        send_json(
            &mut ctrl_w,
            &json!({ "id": "7a", "type": "kill", "payload": { "sessionId": "s1", "expectedIncarnationId": "wrong-inc" } }),
        );
        let refused = read_json_line(&mut ctrl_r);
        assert_eq!(refused["payload"]["outcome"], "refused");
        assert_eq!(refused["payload"]["reason"], "replaced");

        send_json(
            &mut ctrl_w,
            &json!({ "id": "7a2", "type": "kill", "payload": { "sessionId": "s1", "expectedIncarnationId": inc_id, "requireIdle": true } }),
        );
        let idle_unsupported = read_json_line(&mut ctrl_r);
        assert_eq!(idle_unsupported["payload"]["outcome"], "refused");
        assert_eq!(idle_unsupported["payload"]["reason"], "unsupported");

        send_json(
            &mut ctrl_w,
            &json!({ "id": "7b", "type": "kill", "payload": { "sessionId": "s1", "expectedIncarnationId": inc_id, "requireUnattached": true } }),
        );
        assert_eq!(read_json_line(&mut ctrl_r)["payload"]["outcome"], "ended");

        send_json(
            &mut ctrl_w,
            &json!({ "id": "7c", "type": "kill", "payload": { "sessionId": "s1", "expectedIncarnationId": inc_id } }),
        );
        assert_eq!(
            read_json_line(&mut ctrl_r)["payload"]["outcome"],
            "already_exited"
        );

        // 8. Natural exit auto-prunes session from listSessions
        send_json(
            &mut ctrl_w,
            &json!({
                "id": "8a",
                "type": "createOrAttach",
                "payload": {
                    "sessionId": "ephemeral",
                    "cols": 80,
                    "rows": 24,
                    "command": "echo BYE && exit 0"
                }
            }),
        );
        assert_eq!(read_json_line(&mut ctrl_r)["ok"], true);
        let prune_deadline = Instant::now() + Duration::from_secs(5);
        let mut pruned = false;
        while Instant::now() < prune_deadline {
            send_json(&mut ctrl_w, &json!({ "id": "8b", "type": "listSessions" }));
            let ls = read_json_line(&mut ctrl_r);
            if ls["payload"]["sessions"].as_array().unwrap().is_empty() {
                pruned = true;
                break;
            }
            thread::sleep(Duration::from_millis(30));
        }
        assert!(pruned, "naturally exited session must be auto-pruned");

        // 8b. agentSessionEnsure: invalid claim rejected before spawn; valid claim creates then adopts same ptyId.
        send_json(
            &mut ctrl_w,
            &json!({
                "id": "8c",
                "type": "createOrAttach",
                "payload": {
                    "sessionId": "bad-claim",
                    "cols": 80,
                    "rows": 24,
                    "agentSessionEnsure": { "claim": { "digestVersion": 2 }, "surface": {} }
                }
            }),
        );
        let bad_claim = read_json_line(&mut ctrl_r);
        assert_eq!(bad_claim["ok"], false);
        assert_eq!(bad_claim["error"], "agent_session_identity_required");

        let valid_ensure = json!({
            "claim": {
                "digestVersion": 1,
                "keyId": "k1",
                "identityDigest": "id-digest-1",
                "worktreeScopeDigest": "wt-digest-1",
                "agent": "claude"
            },
            "surface": {
                "worktreeId": "wt-1",
                "tabId": "tab-1",
                "leafId": "leaf-1",
                "terminalHandle": "term-1"
            }
        });
        send_json(
            &mut ctrl_w,
            &json!({
                "id": "8d",
                "type": "createOrAttach",
                "payload": {
                    "sessionId": "claimed-1",
                    "cols": 80,
                    "rows": 24,
                    "shellOverride": "/bin/sh",
                    "agentSessionEnsure": valid_ensure
                }
            }),
        );
        let created_claim = read_json_line(&mut ctrl_r);
        assert_eq!(created_claim["ok"], true);
        assert_eq!(created_claim["payload"]["agentSessionEnsure"]["disposition"], "created");
        assert_eq!(created_claim["payload"]["agentSessionEnsure"]["owner"]["ptyId"], "claimed-1");

        // Second request with a different sessionId but same claim must adopt claimed-1.
        send_json(
            &mut ctrl_w,
            &json!({
                "id": "8e",
                "type": "createOrAttach",
                "payload": {
                    "sessionId": "claimed-2",
                    "cols": 80,
                    "rows": 24,
                    "shellOverride": "/bin/sh",
                    "agentSessionEnsure": valid_ensure
                }
            }),
        );
        let adopted_claim = read_json_line(&mut ctrl_r);
        assert_eq!(adopted_claim["ok"], true);
        assert_eq!(adopted_claim["payload"]["isNew"], false);
        assert_eq!(adopted_claim["payload"]["agentSessionEnsure"]["disposition"], "adopted");
        assert_eq!(adopted_claim["payload"]["agentSessionEnsure"]["owner"]["ptyId"], "claimed-1");

        send_json(
            &mut ctrl_w,
            &json!({ "id": "8f", "type": "kill", "payload": { "sessionId": "claimed-1" } }),
        );
        assert_eq!(read_json_line(&mut ctrl_r)["ok"], true);

        send_json(&mut ctrl_w, &json!({ "id": "9", "type": "shutdownIfIdle" }));
        let idle = read_json_line(&mut ctrl_r);
        assert_eq!(idle["payload"]["retiring"], true);

        let status = daemon.0.wait().expect("wait daemon exit");
        assert!(status.success());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn torture_concurrent_spawn_stalled_client_bg_jobs_and_dos_guards() {
        let dir = unique_temp_dir("torture");
        let sock = dir.join("d.sock");
        let tok_path = dir.join("d.tok");

        let mut daemon = GuardChild(
            Command::new(env!("CARGO_BIN_EXE_orca-terminal-host"))
                .args([
                    "--socket",
                    sock.to_str().unwrap(),
                    "--token",
                    tok_path.to_str().unwrap(),
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .expect("spawn orca-terminal-host"),
        );

        let token = wait_for_file(&tok_path, Duration::from_secs(5));

        // 1. Pre-auth oversized line must be rejected without crashing the daemon.
        if let Ok(mut dos) = UnixStream::connect(&sock) {
            let _ = dos.write_all(&vec![b'x'; 80 * 1024]);
        }

        // 2. Attach one stalled stream client (never reads) and one healthy client.
        let mut c_bad = UnixStream::connect(&sock).unwrap();
        let mut r_bad = BufReader::new(c_bad.try_clone().unwrap());
        send_json(
            &mut c_bad,
            &json!({ "type": "hello", "version": 67, "token": token, "clientId": "stalled", "role": "control" }),
        );
        assert_eq!(read_json_line(&mut r_bad)["ok"], true);
        let mut s_bad = UnixStream::connect(&sock).unwrap();
        send_json(
            &mut s_bad,
            &json!({ "type": "hello", "version": 67, "token": token, "clientId": "stalled", "role": "stream", "streamFraming": "binary-v1" }),
        );

        let mut c_ok = UnixStream::connect(&sock).unwrap();
        let mut r_ok = BufReader::new(c_ok.try_clone().unwrap());
        send_json(
            &mut c_ok,
            &json!({ "type": "hello", "version": 67, "token": token, "clientId": "healthy", "role": "control" }),
        );
        assert_eq!(read_json_line(&mut r_ok)["ok"], true);
        let mut s_ok = UnixStream::connect(&sock).unwrap();
        s_ok.set_read_timeout(Some(Duration::from_secs(8))).unwrap();
        send_json(
            &mut s_ok,
            &json!({ "type": "hello", "version": 67, "token": token, "clientId": "healthy", "role": "stream", "streamFraming": "binary-v1" }),
        );
        let mut hbuf = Vec::new();
        loop {
            let mut b = [0u8; 1];
            s_ok.read_exact(&mut b).unwrap();
            hbuf.push(b[0]);
            if b[0] == b'\n' {
                break;
            }
        }
        assert_eq!(serde_json::from_slice::<Value>(&hbuf).unwrap()["ok"], true);

        // 3. Concurrent createOrAttach race (6 threads) must spawn exactly 1 PTY.
        let mut handles = Vec::new();
        for idx in 0..6 {
            let sock_c = sock.clone();
            let tok_c = token.clone();
            handles.push(thread::spawn(move || {
                let mut s = UnixStream::connect(&sock_c).unwrap();
                let mut r = BufReader::new(s.try_clone().unwrap());
                send_json(
                    &mut s,
                    &json!({ "type": "hello", "version": 67, "token": tok_c, "clientId": format!("r-{idx}"), "role": "control" }),
                );
                let _ = read_json_line(&mut r);
                send_json(
                    &mut s,
                    &json!({ "id": format!("r{idx}"), "type": "createOrAttach", "payload": { "sessionId": "race", "cols": 80, "rows": 24, "shellOverride": "/bin/sh" } }),
                );
                read_json_line(&mut r)
            }));
        }
        let mut pids = std::collections::HashSet::new();
        let mut new_count = 0usize;
        for h in handles {
            let res = h.join().unwrap();
            assert_eq!(res["ok"], true);
            if let Some(p) = res["payload"]["pid"].as_u64() {
                pids.insert(p);
            }
            if res["payload"]["isNew"] == true {
                new_count += 1;
            }
        }
        assert_eq!(pids.len(), 1);
        assert_eq!(new_count, 1);

        // 4. Oversized dimensions rejected cleanly.
        send_json(
            &mut c_ok,
            &json!({ "id": "bad", "type": "createOrAttach", "payload": { "sessionId": "bad", "cols": 65535, "rows": 65535 } }),
        );
        assert_eq!(read_json_line(&mut r_ok)["ok"], false);

        // 5. Background job detection (`sleep 5 &`).
        send_json(
            &mut c_ok,
            &json!({ "id": "notify_bg", "type": "write", "payload": { "sessionId": "race", "data": "sleep 5 &\n" } }),
        );
        let bg_deadline = Instant::now() + Duration::from_secs(3);
        let mut saw_child = false;
        while Instant::now() < bg_deadline {
            send_json(
                &mut c_ok,
                &json!({ "id": "insp", "type": "inspectProcess", "payload": { "sessionId": "race" } }),
            );
            let insp = read_json_line(&mut r_ok);
            if insp["payload"]["hasChildProcesses"] == true {
                saw_child = true;
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
        assert!(saw_child, "expected sleep 5 & to be detected as child process");

        send_json(
            &mut c_ok,
            &json!({ "id": "k", "type": "kill", "payload": { "sessionId": "race" } }),
        );
        assert_eq!(read_json_line(&mut r_ok)["ok"], true);
        send_json(&mut c_ok, &json!({ "id": "sd", "type": "shutdownIfIdle" }));
        assert_eq!(read_json_line(&mut r_ok)["payload"]["retiring"], true);
        drop(s_bad);
        drop(c_bad);
        drop(s_ok);
        drop(c_ok);
        assert!(daemon.0.wait().unwrap().success());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn live_pty_handover_across_three_daemons_preserves_pids_env_cwd_and_io() {
        let dir = unique_temp_dir("handover");
        let spawn_daemon = |tag: &str| {
            let sock = dir.join(format!("{tag}.sock"));
            let tok_path = dir.join(format!("{tag}.tok"));
            let child = GuardChild(
                Command::new(env!("CARGO_BIN_EXE_orca-terminal-host"))
                    .args([
                        "--socket",
                        sock.to_str().unwrap(),
                        "--token",
                        tok_path.to_str().unwrap(),
                    ])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::piped())
                    .spawn()
                    .expect("spawn daemon"),
            );
            let token = wait_for_file(&tok_path, Duration::from_secs(5));
            (child, sock, token)
        };
        let connect_ctrl = |sock: &PathBuf, token: &str, cid: &str| {
            let mut s = UnixStream::connect(sock).unwrap();
            s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut r = BufReader::new(s.try_clone().unwrap());
            send_json(
                &mut s,
                &json!({ "type": "hello", "version": 67, "token": token, "clientId": cid, "role": "control" }),
            );
            assert_eq!(read_json_line(&mut r)["ok"], true);
            (s, r)
        };

        let (mut d1, sock1, tok1) = spawn_daemon("d1");
        let (mut d2, sock2, tok2) = spawn_daemon("d2");
        let (mut d3, sock3, tok3) = spawn_daemon("d3");

        let (mut c1, mut r1) = connect_ctrl(&sock1, &tok1, "m1");
        // Spawn 10 live interactive shells on Daemon 1 with unique shell variables + CWD.
        let count = 10usize;
        let mut orig_pids = Vec::new();
        let mut orig_incs = Vec::new();
        for i in 0..count {
            send_json(
                &mut c1,
                &json!({
                    "id": format!("c-{i}"),
                    "type": "createOrAttach",
                    "payload": {
                        "sessionId": format!("live-{i}"),
                        "cols": 80,
                        "rows": 24,
                        "shellOverride": "/bin/sh",
                        "cwd": dir.to_str().unwrap()
                    }
                }),
            );
            let resp = read_json_line(&mut r1);
            assert_eq!(resp["ok"], true);
            orig_pids.push(resp["payload"]["pid"].as_u64().unwrap());
            orig_incs.push(resp["payload"]["incarnationId"].as_str().unwrap().to_string());
            send_json(
                &mut c1,
                &json!({
                    "id": format!("notify_w-{i}"),
                    "type": "write",
                    "payload": {
                        "sessionId": format!("live-{i}"),
                        "data": format!("export HANDOVER_TOKEN=SECRET_{i}; printf '\\033]7;file://localhost/tmp/ho-{i}\\007BEFORE_{i}\\n'\n")
                    }
                }),
            );
        }
        // Wait until all 10 shells have emitted BEFORE_i into Daemon 1's VT emulator.
        let deadline = Instant::now() + Duration::from_secs(5);
        for i in 0..count {
            loop {
                send_json(
                    &mut c1,
                    &json!({ "id": "sn", "type": "getSnapshot", "payload": { "sessionId": format!("live-{i}") } }),
                );
                let sn = read_json_line(&mut r1);
                if sn["payload"]["snapshot"]["snapshotAnsi"]
                    .as_str()
                    .unwrap_or("")
                    .contains(&format!("BEFORE_{i}"))
                {
                    break;
                }
                assert!(Instant::now() < deadline, "timed out waiting for BEFORE_{i}");
                thread::sleep(Duration::from_millis(20));
            }
        }

        // HOP 1: Export all 10 live PTYs from Daemon 1 -> Daemon 2, then shut down Daemon 1 completely!
        send_json(
            &mut c1,
            &json!({
                "id": "exp1",
                "type": "exportSessions",
                "payload": { "targetSocketPath": sock2.to_str().unwrap(), "targetToken": tok2 }
            }),
        );
        let exp1 = read_json_line(&mut r1);
        assert_eq!(exp1["ok"], true, "export1 failed: {exp1}");
        assert_eq!(exp1["payload"]["exported"], count);

        send_json(&mut c1, &json!({ "id": "sd1", "type": "shutdownIfIdle" }));
        assert_eq!(read_json_line(&mut r1)["payload"]["retiring"], true);
        drop(c1);
        drop(r1);
        assert!(d1.0.wait().unwrap().success(), "Daemon 1 must exit cleanly after handover");

        // HOP 2: Export all 10 ALREADY-ADOPTED live PTYs from Daemon 2 -> Daemon 3, then shut down Daemon 2!
        let (mut c2, mut r2) = connect_ctrl(&sock2, &tok2, "m2");
        send_json(
            &mut c2,
            &json!({
                "id": "exp2",
                "type": "exportSessions",
                "payload": { "targetSocketPath": sock3.to_str().unwrap(), "targetToken": tok3 }
            }),
        );
        let exp2 = read_json_line(&mut r2);
        assert_eq!(exp2["ok"], true, "export2 failed: {exp2}");
        assert_eq!(exp2["payload"]["exported"], count);

        send_json(&mut c2, &json!({ "id": "sd2", "type": "shutdownIfIdle" }));
        assert_eq!(read_json_line(&mut r2)["payload"]["retiring"], true);
        drop(c2);
        drop(r2);
        assert!(d2.0.wait().unwrap().success(), "Daemon 2 must exit cleanly after hop 2");

        // Verify on Daemon 3: all 10 sessions have IDENTICAL PIDs, incarnationIds, CWD, scrollback,
        // AND the live shell process still holds HANDOVER_TOKEN=SECRET_i and responds to new commands + resize!
        let (mut c3, mut r3) = connect_ctrl(&sock3, &tok3, "m3");
        send_json(&mut c3, &json!({ "id": "ls3", "type": "listSessions" }));
        let ls3 = read_json_line(&mut r3);
        assert_eq!(ls3["payload"]["sessions"].as_array().unwrap().len(), count);

        for i in 0..count {
            let sid = format!("live-{i}");
            send_json(
                &mut c3,
                &json!({ "id": format!("att-{i}"), "type": "createOrAttach", "payload": { "sessionId": sid, "cols": 80, "rows": 24, "attachOnly": true } }),
            );
            let att = read_json_line(&mut r3);
            assert_eq!(att["ok"], true);
            assert_eq!(att["payload"]["isNew"], false);
            assert_eq!(att["payload"]["pid"].as_u64().unwrap(), orig_pids[i]);
            assert_eq!(att["payload"]["incarnationId"], orig_incs[i]);
            assert_eq!(att["payload"]["snapshot"]["cwd"], format!("/tmp/ho-{i}"));
            assert!(att["payload"]["snapshot"]["snapshotAnsi"]
                .as_str()
                .unwrap()
                .contains(&format!("BEFORE_{i}")));

            // Resize adopted PTY + write a command proving the EXACT same shell process is alive!
            send_json(
                &mut c3,
                &json!({ "id": format!("rz-{i}"), "type": "resize", "payload": { "sessionId": sid, "cols": 100, "rows": 30 } }),
            );
            assert_eq!(read_json_line(&mut r3)["ok"], true);
            send_json(
                &mut c3,
                &json!({ "id": format!("notify_after-{i}"), "type": "write", "payload": { "sessionId": sid, "data": "echo AFTER_${HANDOVER_TOKEN}_PID=$$\n" } }),
            );
        }

        let after_deadline = Instant::now() + Duration::from_secs(5);
        for (i, &orig_pid) in orig_pids.iter().enumerate() {
            let expected = format!("AFTER_SECRET_{i}_PID={orig_pid}");
            loop {
                send_json(
                    &mut c3,
                    &json!({ "id": "sn3", "type": "getSnapshot", "payload": { "sessionId": format!("live-{i}") } }),
                );
                let sn = read_json_line(&mut r3);
                if sn["payload"]["snapshot"]["snapshotAnsi"]
                    .as_str()
                    .unwrap_or("")
                    .contains(&expected)
                {
                    break;
                }
                assert!(
                    Instant::now() < after_deadline,
                    "expected {expected} after 2-hop live handover on live-{i}"
                );
                thread::sleep(Duration::from_millis(20));
            }
        }

        // Clean shutdown of Daemon 3 + all 10 migrated shells.
        send_json(
            &mut c3,
            &json!({ "id": "sd3", "type": "shutdown", "payload": { "killSessions": true } }),
        );
        assert_eq!(read_json_line(&mut r3)["ok"], true);
        drop(c3);
        drop(r3);
        assert!(d3.0.wait().unwrap().success());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn export_sessions_with_retire_retires_atomically_without_a_separate_shutdown() {
        let dir = unique_temp_dir("retire");
        let spawn_daemon = |tag: &str| {
            let sock = dir.join(format!("{tag}.sock"));
            let tok_path = dir.join(format!("{tag}.tok"));
            let child = GuardChild(
                Command::new(env!("CARGO_BIN_EXE_orca-terminal-host"))
                    .args([
                        "--socket",
                        sock.to_str().unwrap(),
                        "--token",
                        tok_path.to_str().unwrap(),
                    ])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::piped())
                    .spawn()
                    .expect("spawn daemon"),
            );
            let token = wait_for_file(&tok_path, Duration::from_secs(5));
            (child, sock, token)
        };
        let (mut d1, sock1, tok1) = spawn_daemon("d1");
        let (d2, sock2, tok2) = spawn_daemon("d2");

        let mut c1 = UnixStream::connect(&sock1).unwrap();
        c1.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut r1 = BufReader::new(c1.try_clone().unwrap());
        send_json(
            &mut c1,
            &json!({ "type": "hello", "version": 67, "token": tok1, "clientId": "m1", "role": "control" }),
        );
        assert_eq!(read_json_line(&mut r1)["ok"], true);
        send_json(
            &mut c1,
            &json!({
                "id": "c0",
                "type": "createOrAttach",
                "payload": { "sessionId": "live-0", "cols": 80, "rows": 24, "shellOverride": "/bin/sh", "cwd": dir.to_str().unwrap() }
            }),
        );
        let created = read_json_line(&mut r1);
        assert_eq!(created["ok"], true);
        let pid = created["payload"]["pid"].as_u64().unwrap();

        // One round-trip exports every PTY and retires the incumbent under the same spawn gate:
        // no separate shutdownIfIdle, so nothing can be admitted and lost in between.
        send_json(
            &mut c1,
            &json!({
                "id": "exp",
                "type": "exportSessions",
                "payload": { "targetSocketPath": sock2.to_str().unwrap(), "targetToken": tok2, "retire": true }
            }),
        );
        let exp = read_json_line(&mut r1);
        assert_eq!(exp["ok"], true, "export failed: {exp}");
        assert_eq!(exp["payload"]["exported"], 1);
        assert_eq!(exp["payload"]["retiring"], true, "retire must commit with the export: {exp}");
        drop(c1);
        drop(r1);
        assert!(d1.0.wait().unwrap().success(), "incumbent must exit after retiring export");

        let mut c2 = UnixStream::connect(&sock2).unwrap();
        c2.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut r2 = BufReader::new(c2.try_clone().unwrap());
        send_json(
            &mut c2,
            &json!({ "type": "hello", "version": 67, "token": tok2, "clientId": "m2", "role": "control" }),
        );
        assert_eq!(read_json_line(&mut r2)["ok"], true);
        send_json(
            &mut c2,
            &json!({ "id": "att", "type": "createOrAttach", "payload": { "sessionId": "live-0", "cols": 80, "rows": 24, "attachOnly": true } }),
        );
        let att = read_json_line(&mut r2);
        assert_eq!(att["ok"], true);
        assert_eq!(att["payload"]["isNew"], false);
        assert_eq!(att["payload"]["pid"].as_u64().unwrap(), pid);

        send_json(
            &mut c2,
            &json!({ "id": "sd", "type": "shutdown", "payload": { "killSessions": true } }),
        );
        assert_eq!(read_json_line(&mut r2)["ok"], true);
        drop(c2);
        drop(r2);
        let mut d2 = d2;
        assert!(d2.0.wait().unwrap().success());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn inspect_process_emits_foreground_evidence_for_idle_busy_mismatch_exited_and_handover() {
        let dir = unique_temp_dir("evid");
        let spawn_daemon = |tag: &str| {
            let sock = dir.join(format!("{tag}.sock"));
            let tok_path = dir.join(format!("{tag}.tok"));
            let child = GuardChild(
                Command::new(env!("CARGO_BIN_EXE_orca-terminal-host"))
                    .args([
                        "--socket",
                        sock.to_str().unwrap(),
                        "--token",
                        tok_path.to_str().unwrap(),
                    ])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::piped())
                    .spawn()
                    .expect("spawn daemon"),
            );
            let token = wait_for_file(&tok_path, Duration::from_secs(5));
            (child, sock, token)
        };
        let connect_ctrl = |sock: &PathBuf, token: &str, cid: &str| {
            let mut s = UnixStream::connect(sock).unwrap();
            s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut r = BufReader::new(s.try_clone().unwrap());
            send_json(
                &mut s,
                &json!({ "type": "hello", "version": 67, "token": token, "clientId": cid, "role": "control" }),
            );
            assert_eq!(read_json_line(&mut r)["ok"], true);
            (s, r)
        };

        let (mut d1, sock1, tok1) = spawn_daemon("d1");
        let (mut d2, sock2, tok2) = spawn_daemon("d2");
        let (mut c1, mut r1) = connect_ctrl(&sock1, &tok1, "c1");

        // Spawn an interactive shell session.
        send_json(
            &mut c1,
            &json!({
                "id": "c-idle",
                "type": "createOrAttach",
                "payload": {
                    "sessionId": "s-evid",
                    "cols": 80,
                    "rows": 24,
                    "shellOverride": "/bin/sh",
                    "cwd": dir.to_str().unwrap()
                }
            }),
        );
        let created = read_json_line(&mut r1);
        assert_eq!(created["ok"], true);
        let shell_pid = created["payload"]["pid"].as_u64().unwrap();
        let inc_id = created["payload"]["incarnationId"]
            .as_str()
            .unwrap()
            .to_string();

        // 1. Idle shell emits live PosixFence evidence with processName: null and hasChildProcesses: false.
        let idle_deadline = Instant::now() + Duration::from_secs(3);
        let idle_payload = loop {
            send_json(
                &mut c1,
                &json!({
                    "id": "i-idle",
                    "type": "inspectProcess",
                    "payload": { "sessionId": "s-evid", "expectedIncarnationId": inc_id }
                }),
            );
            let resp = read_json_line(&mut r1);
            assert_eq!(resp["ok"], true);
            if resp["payload"]["idleShellProven"] == true
                && resp["payload"]["foregroundProcessEvidence"]["verdict"] == "live"
            {
                break resp["payload"].clone();
            }
            assert!(
                Instant::now() < idle_deadline,
                "timed out waiting for idle shell PosixFence evidence: {resp}"
            );
            thread::sleep(Duration::from_millis(20));
        };
        assert_eq!(idle_payload["foregroundProcess"], Value::Null);
        assert_eq!(idle_payload["hasChildProcesses"], false);
        assert_eq!(idle_payload["idleShellProven"], true);
        assert_eq!(idle_payload["runningWork"], "unverifiable");
        let idle_ev = &idle_payload["foregroundProcessEvidence"];
        let auth_gen = idle_ev["authorityGeneration"].as_str().unwrap().to_string();
        assert!(!auth_gen.is_empty());
        let epoch1 = idle_ev["observationEpoch"].as_u64().unwrap();
        assert!(epoch1 >= 1);
        assert_eq!(idle_ev["capturedAgeMs"], 0);
        assert_eq!(idle_ev["ptyId"], "s-evid");
        assert_eq!(idle_ev["ptyIncarnationId"], inc_id);
        assert_eq!(idle_ev["verdict"], "live");
        assert_eq!(idle_ev["processName"], Value::Null);
        assert_eq!(idle_ev["fence"]["platform"], "posix");
        assert_eq!(idle_ev["fence"]["shellPid"], shell_pid);
        assert!(!idle_ev["fence"]["shellStartTime"].as_str().unwrap().is_empty());
        assert!(!idle_ev["fence"]["tty"].as_str().unwrap().is_empty());
        assert_eq!(idle_ev["fence"]["foregroundPgid"], shell_pid);
        assert!(idle_ev["fence"].get("process").is_none());

        // 2. Incarnation mismatch returns unverifiable evidence (not an RPC error) with monotonic epoch.
        send_json(
            &mut c1,
            &json!({
                "id": "i-mismatch",
                "type": "inspectProcess",
                "payload": { "sessionId": "s-evid", "expectedIncarnationId": "wrong-inc" }
            }),
        );
        let mismatch_resp = read_json_line(&mut r1);
        assert_eq!(mismatch_resp["ok"], true);
        let mismatch_ev = &mismatch_resp["payload"]["foregroundProcessEvidence"];
        assert_eq!(mismatch_ev["authorityGeneration"], auth_gen);
        let epoch2 = mismatch_ev["observationEpoch"].as_u64().unwrap();
        assert!(epoch2 > epoch1);
        assert_eq!(mismatch_ev["ptyId"], "s-evid");
        assert_eq!(mismatch_ev["ptyIncarnationId"], inc_id);
        assert_eq!(mismatch_ev["verdict"], "unverifiable");
        assert_eq!(mismatch_ev["reason"], "incarnation_mismatch");
        assert!(mismatch_resp["payload"].get("idleShellProven").is_none());

        // 3. Busy foreground command (`sleep 5`) emits hasChildProcesses: true + live evidence with process fence.
        send_json(
            &mut c1,
            &json!({
                "id": "notify_fg",
                "type": "write",
                "payload": { "sessionId": "s-evid", "data": "sleep 5\n" }
            }),
        );
        let busy_deadline = Instant::now() + Duration::from_secs(3);
        let busy_payload = loop {
            send_json(
                &mut c1,
                &json!({
                    "id": "i-busy",
                    "type": "inspectProcess",
                    "payload": { "sessionId": "s-evid", "expectedIncarnationId": inc_id }
                }),
            );
            let resp = read_json_line(&mut r1);
            assert_eq!(resp["ok"], true);
            if resp["payload"]["hasChildProcesses"] == true
                && resp["payload"]["foregroundProcessEvidence"]["processName"]
                    .as_str()
                    .is_some()
            {
                break resp["payload"].clone();
            }
            assert!(
                Instant::now() < busy_deadline,
                "timed out waiting for busy foreground evidence: {resp}"
            );
            thread::sleep(Duration::from_millis(30));
        };
        assert_eq!(busy_payload["hasChildProcesses"], true);
        assert!(busy_payload.get("idleShellProven").is_none());
        let busy_name = busy_payload["foregroundProcess"].as_str().unwrap();
        assert!(busy_name.contains("sleep"), "expected sleep, got {busy_name}");
        let busy_ev = &busy_payload["foregroundProcessEvidence"];
        assert_eq!(busy_ev["authorityGeneration"], auth_gen);
        let epoch3 = busy_ev["observationEpoch"].as_u64().unwrap();
        assert!(epoch3 > epoch2);
        assert_eq!(busy_ev["verdict"], "live");
        assert_eq!(busy_ev["processName"], busy_name);
        assert_eq!(busy_ev["fence"]["platform"], "posix");
        assert_eq!(busy_ev["fence"]["shellPid"], shell_pid);
        let fg_pgid = busy_ev["fence"]["foregroundPgid"].as_u64().unwrap();
        assert_ne!(fg_pgid, shell_pid);
        assert_eq!(busy_ev["fence"]["process"]["pid"], fg_pgid);
        assert!(!busy_ev["fence"]["process"]["startTime"]
            .as_str()
            .unwrap()
            .is_empty());

        // Interrupt `sleep 5` so the shell returns to idle.
        send_json(
            &mut c1,
            &json!({ "id": "sigint", "type": "signal", "payload": { "sessionId": "s-evid", "signal": "SIGINT" } }),
        );
        assert_eq!(read_json_line(&mut r1)["ok"], true);
        let return_deadline = Instant::now() + Duration::from_secs(3);
        loop {
            send_json(
                &mut c1,
                &json!({
                    "id": "i-ret",
                    "type": "inspectProcess",
                    "payload": { "sessionId": "s-evid", "expectedIncarnationId": inc_id }
                }),
            );
            let resp = read_json_line(&mut r1);
            if resp["payload"]["hasChildProcesses"] == false {
                break;
            }
            assert!(
                Instant::now() < return_deadline,
                "timed out waiting for shell to return to idle: {resp}"
            );
            thread::sleep(Duration::from_millis(30));
        }

        // 3b. A shell-named foreground leader (`sh -c 'sleep 5; true'`) must still report hasChildProcesses: true.
        send_json(
            &mut c1,
            &json!({
                "id": "notify_sh_fg",
                "type": "write",
                "payload": { "sessionId": "s-evid", "data": "sh -c 'sleep 5; true'\n" }
            }),
        );
        let sh_fg_deadline = Instant::now() + Duration::from_secs(3);
        let sh_fg_payload = loop {
            send_json(
                &mut c1,
                &json!({
                    "id": "i-sh-fg",
                    "type": "inspectProcess",
                    "payload": { "sessionId": "s-evid", "expectedIncarnationId": inc_id }
                }),
            );
            let resp = read_json_line(&mut r1);
            assert_eq!(resp["ok"], true);
            if resp["payload"]["hasChildProcesses"] == true {
                break resp["payload"].clone();
            }
            assert!(
                Instant::now() < sh_fg_deadline,
                "timed out waiting for sh -c foreground job to set hasChildProcesses=true: {resp}"
            );
            thread::sleep(Duration::from_millis(30));
        };
        assert_eq!(sh_fg_payload["hasChildProcesses"], true);
        assert!(sh_fg_payload.get("idleShellProven").is_none());
        assert_eq!(
            sh_fg_payload["foregroundProcessEvidence"]["verdict"],
            "live"
        );

        send_json(
            &mut c1,
            &json!({ "id": "sigint2", "type": "signal", "payload": { "sessionId": "s-evid", "signal": "SIGINT" } }),
        );
        assert_eq!(read_json_line(&mut r1)["ok"], true);
        let return2_deadline = Instant::now() + Duration::from_secs(3);
        loop {
            send_json(
                &mut c1,
                &json!({
                    "id": "i-ret2",
                    "type": "inspectProcess",
                    "payload": { "sessionId": "s-evid", "expectedIncarnationId": inc_id }
                }),
            );
            let resp = read_json_line(&mut r1);
            if resp["payload"]["hasChildProcesses"] == false {
                break;
            }
            assert!(
                Instant::now() < return2_deadline,
                "timed out waiting for shell to return to idle after sh -c: {resp}"
            );
            thread::sleep(Duration::from_millis(30));
        }

        // 4. Handed-over session on daemon 2 still emits live PosixFence evidence with a new authorityGeneration.
        send_json(
            &mut c1,
            &json!({
                "id": "exp",
                "type": "exportSessions",
                "payload": { "targetSocketPath": sock2.to_str().unwrap(), "targetToken": tok2, "retire": true }
            }),
        );
        assert_eq!(read_json_line(&mut r1)["ok"], true);
        drop(c1);
        drop(r1);
        assert!(d1.0.wait().unwrap().success());

        let (mut c2, mut r2) = connect_ctrl(&sock2, &tok2, "c2");
        send_json(
            &mut c2,
            &json!({
                "id": "i-ho",
                "type": "inspectProcess",
                "payload": { "sessionId": "s-evid", "expectedIncarnationId": inc_id }
            }),
        );
        let ho_resp = read_json_line(&mut r2);
        assert_eq!(ho_resp["ok"], true);
        let ho_ev = &ho_resp["payload"]["foregroundProcessEvidence"];
        assert_ne!(ho_ev["authorityGeneration"], auth_gen);
        assert_eq!(ho_ev["verdict"], "live");
        assert_eq!(ho_ev["processName"], Value::Null);
        assert_eq!(ho_ev["fence"]["platform"], "posix");
        assert_eq!(ho_ev["fence"]["shellPid"], shell_pid);
        assert_eq!(ho_ev["fence"]["tty"], idle_ev["fence"]["tty"]);

        // 5. Natural shell exit emits verdict: "exited" evidence for matching expectedIncarnationId.
        send_json(
            &mut c2,
            &json!({
                "id": "notify_exit",
                "type": "write",
                "payload": { "sessionId": "s-evid", "data": "exit 0\n" }
            }),
        );
        let exit_deadline = Instant::now() + Duration::from_secs(3);
        let exited_payload = loop {
            send_json(
                &mut c2,
                &json!({
                    "id": "i-exit",
                    "type": "inspectProcess",
                    "payload": { "sessionId": "s-evid", "expectedIncarnationId": inc_id }
                }),
            );
            let resp = read_json_line(&mut r2);
            if resp["ok"] == true
                && resp["payload"]["foregroundProcessEvidence"]["verdict"] == "exited"
            {
                break resp["payload"].clone();
            }
            assert!(
                Instant::now() < exit_deadline,
                "timed out waiting for exited tombstone evidence: {resp}"
            );
            thread::sleep(Duration::from_millis(25));
        };
        assert_eq!(exited_payload["foregroundProcess"], Value::Null);
        assert_eq!(exited_payload["hasChildProcesses"], false);
        assert!(exited_payload.get("verdict").is_none());
        let exited_ev = &exited_payload["foregroundProcessEvidence"];
        assert_eq!(exited_ev["ptyId"], "s-evid");
        assert_eq!(exited_ev["ptyIncarnationId"], inc_id);
        assert_eq!(exited_ev["verdict"], "exited");
        assert_eq!(exited_ev["reason"], "pty_exit_0");

        // Missing expectedIncarnationId on an exited session returns Session not found (Node parity).
        send_json(
            &mut c2,
            &json!({
                "id": "i-exit-no-inc",
                "type": "inspectProcess",
                "payload": { "sessionId": "s-evid" }
            }),
        );
        assert_eq!(read_json_line(&mut r2)["ok"], false);

        send_json(
            &mut c2,
            &json!({ "id": "sd2", "type": "shutdown", "payload": { "killSessions": true } }),
        );
        assert_eq!(read_json_line(&mut r2)["ok"], true);
        drop(c2);
        drop(r2);
        assert!(d2.0.wait().unwrap().success());
        let _ = fs::remove_dir_all(&dir);
    }
}

#[cfg(windows)]
mod windows_tests {
    use interprocess::local_socket::traits::Stream as _;
    use interprocess::local_socket::{GenericFilePath, Stream, ToFsName};
    use serde_json::{json, Value};
    use std::fs;
    use std::io::{Read, Write};
    use std::process::{Child, Command, Stdio};
    use std::thread;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    struct GuardChild(Child);
    impl Drop for GuardChild {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    fn read_line_bytes(stream: &mut Stream) -> Value {
        let mut buf = Vec::new();
        loop {
            let mut b = [0u8; 1];
            stream.read_exact(&mut b).expect("read byte");
            buf.push(b[0]);
            if b[0] == b'\n' {
                break;
            }
        }
        serde_json::from_slice(&buf).expect("parse json")
    }

    #[test]
    fn windows_named_pipe_conpty_and_binary_v1_stream_no_deadlock() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .subsec_nanos();
        let pipe_name = format!(r"\\.\pipe\orca-th-it-{}-{nanos}", std::process::id());
        let dir = std::env::temp_dir().join(format!("orca-th-win-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let tok_path = dir.join("daemon.token");

        let mut daemon = GuardChild(
            Command::new(env!("CARGO_BIN_EXE_orca-terminal-host"))
                .args(["--socket", &pipe_name, "--token", tok_path.to_str().unwrap()])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .expect("spawn orca-terminal-host"),
        );

        let daemon_pid = daemon.0.id();
        let watchdog_done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let wd_flag = watchdog_done.clone();
        thread::spawn(move || {
            for _ in 0..200 {
                if wd_flag.load(std::sync::atomic::Ordering::Acquire) {
                    return;
                }
                thread::sleep(Duration::from_millis(100));
            }
            let _ = Command::new("taskkill")
                .args(["/F", "/PID", &daemon_pid.to_string()])
                .status();
            panic!("windows_named_pipe_conpty_and_binary_v1_stream_no_deadlock timed out after 20s");
        });

        let deadline = Instant::now() + Duration::from_secs(5);
        let token = loop {
            if let Ok(t) = fs::read_to_string(&tok_path) {
                if !t.trim().is_empty() {
                    break t.trim().to_string();
                }
            }
            assert!(Instant::now() < deadline, "timed out waiting for token");
            thread::sleep(Duration::from_millis(25));
        };

        let mut ctrl = loop {
            let fs_name = pipe_name.as_str().to_fs_name::<GenericFilePath>().unwrap();
            if let Ok(s) = Stream::connect(fs_name) {
                break s;
            }
            assert!(Instant::now() < deadline, "timed out connecting pipe");
            thread::sleep(Duration::from_millis(25));
        };
        let hello_c = format!(
            "{}\n",
            json!({ "type": "hello", "version": 67, "token": token, "clientId": "win-1", "role": "control" })
        );
        ctrl.write_all(hello_c.as_bytes()).unwrap();
        assert_eq!(read_line_bytes(&mut ctrl)["ok"], true);

        let fs_name = pipe_name.as_str().to_fs_name::<GenericFilePath>().unwrap();
        let mut stream = Stream::connect(fs_name).expect("connect stream pipe");
        let hello_s = format!(
            "{}\n",
            json!({ "type": "hello", "version": 67, "token": token, "clientId": "win-1", "role": "stream", "streamFraming": "binary-v1" })
        );
        stream.write_all(hello_s.as_bytes()).unwrap();
        assert_eq!(read_line_bytes(&mut stream)["streamFraming"], "binary-v1");

        let create = format!(
            "{}\n",
            json!({ "id": "1", "type": "createOrAttach", "payload": { "sessionId": "w1", "cols": 80, "rows": 24, "command": "echo ORCA_WIN_OK" } })
        );
        ctrl.write_all(create.as_bytes()).unwrap();
        let create_resp = read_line_bytes(&mut ctrl);
        assert_eq!(create_resp["ok"], true, "createOrAttach failed: {create_resp}");

        // Must receive binary-v1 DATA_FRAME without deadlocking on Windows synchronous named pipe.
        let mut collected = String::new();
        let mut hdr = [0u8; 5];
        for _ in 0..256 {
            stream.read_exact(&mut hdr).expect("read binary frame hdr");
            let kind = hdr[0];
            let body_len = u32::from_be_bytes(hdr[1..5].try_into().unwrap()) as usize;
            let mut body = vec![0u8; body_len];
            stream.read_exact(&mut body).expect("read binary frame body");
            if kind == 2 {
                let meta_len = u16::from_be_bytes(body[0..2].try_into().unwrap()) as usize;
                let data = String::from_utf8_lossy(&body[2 + meta_len..]);
                collected.push_str(&data);
                if collected.contains("ORCA_WIN_OK") {
                    break;
                }
            } else if kind == 1 {
                let ev: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
                if ev["event"] == "exit" {
                    break;
                }
            }
        }
        assert!(
            collected.contains("ORCA_WIN_OK"),
            "expected ORCA_WIN_OK over Windows binary-v1 pipe, got: {collected:?}"
        );

        // Interactive PowerShell session + notify_ write + file sentinel verification.
        let sentinel = dir.join("ps_sentinel.txt");
        let create_ps = format!(
            "{}\n",
            json!({ "id": "ps1", "type": "createOrAttach", "payload": { "sessionId": "w-ps", "cols": 100, "rows": 24, "cwd": dir.to_string_lossy() } })
        );
        ctrl.write_all(create_ps.as_bytes()).unwrap();
        let ps_resp = read_line_bytes(&mut ctrl);
        assert_eq!(ps_resp["ok"], true, "interactive PS createOrAttach failed: {ps_resp}");
        thread::sleep(Duration::from_millis(800));
        let cmd_line = format!(
            "Set-Content -LiteralPath '{}' -Value 'WIN_PS_OK'\r",
            sentinel.to_string_lossy()
        );
        let write_ps = format!(
            "{}\n",
            json!({ "id": "notify_1", "type": "write", "payload": { "sessionId": "w-ps", "data": cmd_line } })
        );
        ctrl.write_all(write_ps.as_bytes()).unwrap();
        let ps_deadline = Instant::now() + Duration::from_secs(10);
        let mut sentinel_text = String::new();
        while Instant::now() < ps_deadline {
            if let Ok(t) = fs::read_to_string(&sentinel) {
                if t.contains("WIN_PS_OK") {
                    sentinel_text = t;
                    break;
                }
            }
            thread::sleep(Duration::from_millis(100));
        }
        assert!(
            sentinel_text.contains("WIN_PS_OK"),
            "interactive PowerShell write did not execute sentinel command"
        );

        let ps_inc = ps_resp["payload"]["incarnationId"]
            .as_str()
            .unwrap()
            .to_string();
        let win_idle_deadline = Instant::now() + Duration::from_secs(5);
        let win_idle = loop {
            let inspect_ps = format!(
                "{}\n",
                json!({ "id": "win-insp", "type": "inspectProcess", "payload": { "sessionId": "w-ps", "expectedIncarnationId": ps_inc } })
            );
            ctrl.write_all(inspect_ps.as_bytes()).unwrap();
            let resp = read_line_bytes(&mut ctrl);
            assert_eq!(resp["ok"], true, "Windows inspectProcess failed: {resp}");
            if resp["payload"]["childProcessEvidence"] == "no-children" {
                break resp;
            }
            assert!(
                Instant::now() < win_idle_deadline,
                "timed out waiting for idle Windows PowerShell inspection: {resp}"
            );
            thread::sleep(Duration::from_millis(50));
        };
        assert_eq!(win_idle["payload"]["hasChildProcesses"], false);
        assert_eq!(win_idle["payload"]["childProcessEvidence"], "no-children");
        let win_ev = &win_idle["payload"]["foregroundProcessEvidence"];
        assert_eq!(win_ev["ptyId"], "w-ps");
        assert_eq!(win_ev["ptyIncarnationId"], ps_inc);
        assert_eq!(win_ev["verdict"], "unverifiable");
        assert_eq!(win_ev["reason"], "windows_ssh_foreground_unavailable");

        // Running a real child process in PowerShell flips childProcessEvidence to "children".
        let write_busy = format!(
            "{}\n",
            json!({ "id": "notify_busy", "type": "write", "payload": { "sessionId": "w-ps", "data": "ping.exe -n 10 127.0.0.1\r" } })
        );
        ctrl.write_all(write_busy.as_bytes()).unwrap();
        let win_busy_deadline = Instant::now() + Duration::from_secs(5);
        let win_busy = loop {
            let inspect_ps = format!(
                "{}\n",
                json!({ "id": "win-insp-busy", "type": "inspectProcess", "payload": { "sessionId": "w-ps", "expectedIncarnationId": ps_inc } })
            );
            ctrl.write_all(inspect_ps.as_bytes()).unwrap();
            let resp = read_line_bytes(&mut ctrl);
            assert_eq!(resp["ok"], true, "Windows busy inspectProcess failed: {resp}");
            if resp["payload"]["childProcessEvidence"] == "children" {
                break resp;
            }
            assert!(
                Instant::now() < win_busy_deadline,
                "timed out waiting for busy Windows PowerShell inspection: {resp}"
            );
            thread::sleep(Duration::from_millis(50));
        };
        assert_eq!(win_busy["payload"]["hasChildProcesses"], true);
        assert!(win_busy["payload"]["foregroundProcess"]
            .as_str()
            .unwrap_or("")
            .to_ascii_lowercase()
            .contains("ping"));

        let sd = format!(
            "{}\n",
            json!({ "id": "2", "type": "shutdown", "payload": { "killSessions": true } })
        );
        ctrl.write_all(sd.as_bytes()).unwrap();
        assert_eq!(read_line_bytes(&mut ctrl)["ok"], true);
        drop(stream);
        drop(ctrl);
        watchdog_done.store(true, std::sync::atomic::Ordering::Release);
        assert!(daemon.0.wait().unwrap().success());
        let _ = fs::remove_dir_all(&dir);
    }
}
