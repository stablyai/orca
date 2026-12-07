use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc::{self, Receiver},
    Arc, Mutex,
};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

struct TestSidecar {
    child: Child,
    stdin: ChildStdin,
    rx: Receiver<Value>,
    stderr: Arc<Mutex<String>>,
}

impl TestSidecar {
    fn spawn() -> Self {
        Self::spawn_with_env(&[])
    }

    fn spawn_with_env(extra_env: &[(&str, &str)]) -> Self {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_orca-sidecar"));
        cmd.arg("watch")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for (k, v) in extra_env {
            cmd.env(k, v);
        }
        let mut child = cmd.spawn().expect("spawn orca-sidecar");
        let stdin = child.stdin.take().expect("stdin");
        let stdout = child.stdout.take().expect("stdout");
        let stderr_pipe = child.stderr.take().expect("stderr");
        let stderr = Arc::new(Mutex::new(String::new()));
        let stderr_buf = stderr.clone();
        thread::spawn(move || {
            let reader = BufReader::new(stderr_pipe);
            for line in reader.lines().map_while(Result::ok) {
                if let Ok(mut guard) = stderr_buf.lock() {
                    guard.push_str(&line);
                    guard.push('\n');
                }
            }
        });
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                if let Ok(val) = serde_json::from_str::<Value>(&line) {
                    if tx.send(val).is_err() {
                        break;
                    }
                }
            }
        });
        Self {
            child,
            stdin,
            rx,
            stderr,
        }
    }

    fn send(&mut self, msg: Value) {
        writeln!(self.stdin, "{msg}").expect("write stdin");
        self.stdin.flush().expect("flush stdin");
    }

    fn wait_for<F>(&self, label: &str, timeout: Duration, mut pred: F) -> Value
    where
        F: FnMut(&Value) -> bool,
    {
        let deadline = Instant::now() + timeout;
        let mut seen = Vec::new();
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                let err = self.stderr.lock().map(|g| g.clone()).unwrap_or_default();
                panic!("Timed out waiting for {label}; seen: {seen:?}; stderr: {err}");
            }
            match self.rx.recv_timeout(remaining) {
                Ok(msg) => {
                    if pred(&msg) {
                        return msg;
                    }
                    seen.push(msg);
                }
                Err(_) => {
                    let err = self.stderr.lock().map(|g| g.clone()).unwrap_or_default();
                    panic!("Timed out waiting for {label}; seen: {seen:?}; stderr: {err}");
                }
            }
        }
    }

    fn drain(&self) {
        while self.rx.try_recv().is_ok() {}
    }

    fn shutdown(mut self) {
        drop(self.stdin);
        let _ = self.child.wait();
    }
}

fn norm(p: &str) -> String {
    p.replace('\\', "/").to_lowercase()
}

fn unique_temp_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "orca-sidecar-it-{label}-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn has_event(msg: &Value, id: u64, suffix: &str, kind: Option<&str>) -> bool {
    if msg["op"] != "events" || msg["id"] != id {
        return false;
    }
    let Some(events) = msg["events"].as_array() else {
        return false;
    };
    events.iter().any(|e| {
        let path_ok = e["path"]
            .as_str()
            .is_some_and(|p| norm(p).ends_with(&suffix.to_lowercase()));
        let kind_ok = kind.is_none_or(|k| e["type"] == k);
        path_ok && kind_ok
    })
}

#[test]
fn cross_platform_watcher_parity_and_handle_release() {
    let root = unique_temp_dir("parity");
    let dir1 = root.join("basic");
    let git_dir = root.join("fake-git");
    let burst_dir = root.join("burst");
    fs::create_dir_all(&dir1).unwrap();
    fs::create_dir_all(git_dir.join("objects")).unwrap();
    fs::create_dir_all(&burst_dir).unwrap();
    fs::write(git_dir.join("HEAD"), "ref: refs/heads/main\n").unwrap();

    let mut sidecar = TestSidecar::spawn();
    let t = Duration::from_secs(12);
    sidecar.wait_for("delivery-health", t, |m| {
        m["op"] == "delivery-health" && m["state"] == "healthy"
    });

    // 1. Recursive subscribe with ignore + anchored relative regexes
    sidecar.send(json!({
        "op": "subscribe",
        "id": 1,
        "dir": dir1.to_string_lossy(),
        "opts": {
            "ignore": ["ignored_dir"],
            "ignoreGlobs": ["^(?:[^/]+/)*(?:build)(?:/.*)?$", ".*\\.tmp$"]
        },
        "delivery": { "includeDirectoryMetadata": true, "maxEventsPerBatch": 2048 }
    }));
    sidecar.wait_for("sub-1", t, |m| m["op"] == "subscribed" && m["id"] == 1);
    thread::sleep(Duration::from_millis(120));

    // Create -> Update -> Delete
    let f = dir1.join("alpha.txt");
    fs::write(&f, "v1").unwrap();
    sidecar.wait_for("alpha-create", t, |m| {
        has_event(m, 1, "/alpha.txt", Some("create"))
    });
    thread::sleep(Duration::from_millis(80));
    sidecar.drain();

    fs::write(&f, "v2").unwrap();
    sidecar.wait_for("alpha-update", t, |m| {
        has_event(m, 1, "/alpha.txt", Some("update"))
    });
    thread::sleep(Duration::from_millis(80));
    sidecar.drain();

    fs::remove_file(&f).unwrap();
    sidecar.wait_for("alpha-delete", t, |m| {
        has_event(m, 1, "/alpha.txt", Some("delete"))
    });
    sidecar.drain();

    // 2. Atomic rename (.tmp ignored, target emitted) + ignored_dir/build filtered
    fs::create_dir_all(dir1.join("ignored_dir")).unwrap();
    fs::create_dir_all(dir1.join("build")).unwrap();
    fs::write(dir1.join("ignored_dir/secret.txt"), "x").unwrap();
    fs::write(dir1.join("build/out.js"), "x").unwrap();
    let tmp = dir1.join("atomic.tmp");
    let target = dir1.join("atomic.json");
    fs::write(&tmp, "{}").unwrap();
    fs::rename(&tmp, &target).unwrap();
    let ev_msg = sidecar.wait_for("atomic-json", t, |m| has_event(m, 1, "/atomic.json", None));
    let evs = ev_msg["events"].as_array().unwrap();
    assert!(!evs.iter().any(|e| {
        let p = norm(e["path"].as_str().unwrap_or(""));
        p.ends_with(".tmp") || p.contains("/ignored_dir/") || p.contains("/build/")
    }));

    // 3. Moved-in directory synthesizes preexisting files & watches subsequent writes
    let outside = root.join("outside-moved");
    fs::create_dir_all(outside.join("nested")).unwrap();
    fs::write(outside.join("nested/preexisting.ts"), "export const x = 1").unwrap();
    sidecar.drain();
    let moved_dest = dir1.join("moved-in");
    fs::rename(&outside, &moved_dest).unwrap();
    sidecar.wait_for("moved-in-preexisting", t, |m| {
        has_event(m, 1, "/moved-in/nested/preexisting.ts", None)
    });
    sidecar.drain();
    fs::write(moved_dest.join("nested/after.ts"), "export const y = 2").unwrap();
    sidecar.wait_for("moved-in-after", t, |m| {
        has_event(m, 1, "/moved-in/nested/after.ts", None)
    });

    // 4. Simultaneous shallow .git subscription (id=2) including nested logs/HEAD
    sidecar.send(json!({
        "op": "subscribe",
        "id": 2,
        "dir": git_dir.to_string_lossy(),
        "opts": { "mode": "shallow", "include": ["HEAD", "index", "logs/HEAD"] },
        "delivery": { "includeDirectoryMetadata": false, "maxEventsPerBatch": 512 }
    }));
    sidecar.wait_for("sub-2", t, |m| m["op"] == "subscribed" && m["id"] == 2);
    thread::sleep(Duration::from_millis(120));
    sidecar.drain();
    fs::write(git_dir.join("objects/noise"), "x").unwrap();
    fs::write(git_dir.join("HEAD.lock"), "ref: refs/heads/feat\n").unwrap();
    fs::rename(git_dir.join("HEAD.lock"), git_dir.join("HEAD")).unwrap();
    let git_msg = sidecar.wait_for("git-head", t, |m| has_event(m, 2, "/head", None));
    assert!(!git_msg["events"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| norm(e["path"].as_str().unwrap_or("")).contains("/objects/")));
    // Nested shallow include parent created dynamically after subscribe
    fs::create_dir_all(git_dir.join("logs")).unwrap();
    thread::sleep(Duration::from_millis(120));
    sidecar.drain();
    fs::write(git_dir.join("logs/HEAD"), "00000000 commit: init\n").unwrap();
    sidecar.wait_for("git-logs-head", t, |m| {
        has_event(m, 2, "/logs/head", None)
    });

    // 5. Continuous writes must not starve the 50ms flush deadline (STA-20040)
    let stream_file = dir1.join("stream.log");
    sidecar.drain();
    let stream_path = stream_file.clone();
    let stop_writing = Arc::new(AtomicBool::new(false));
    let stop_flag = stop_writing.clone();
    let writer_finished = Arc::new(AtomicBool::new(false));
    let finished_flag = writer_finished.clone();
    let writer = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(4);
        let mut i = 0u32;
        while !stop_flag.load(Ordering::Acquire) && Instant::now() < deadline {
            let _ = fs::write(&stream_path, format!("line-{i}\n"));
            i = i.wrapping_add(1);
            thread::sleep(Duration::from_millis(8));
        }
        finished_flag.store(true, Ordering::Release);
    });
    // Must receive an event BEFORE the producer is stopped (proves mid-stream flush).
    sidecar.wait_for("continuous-write-flush", Duration::from_secs(3), |m| {
        has_event(m, 1, "/stream.log", None)
    });
    assert!(
        !writer_finished.load(Ordering::Acquire),
        "flush arrived only after continuous writer stopped"
    );
    stop_writing.store(true, Ordering::Release);
    let _ = writer.join();

    // 6. Burst overflow (id=3) + unsubscribe + immediate rmdir (proves Windows handle release)
    sidecar.send(json!({
        "op": "subscribe",
        "id": 3,
        "dir": burst_dir.to_string_lossy(),
        "opts": {},
        "delivery": { "includeDirectoryMetadata": false, "maxEventsPerBatch": 15 }
    }));
    sidecar.wait_for("sub-3", t, |m| m["op"] == "subscribed" && m["id"] == 3);
    thread::sleep(Duration::from_millis(120));
    sidecar.drain();
    for i in 0..120 {
        let _ = fs::write(burst_dir.join(format!("b-{i}.txt")), "x");
    }
    sidecar.wait_for("burst-overflow", t, |m| {
        m["op"] == "overflow" && m["id"] == 3
    });

    sidecar.send(json!({ "op": "unsubscribe", "id": 3 }));
    sidecar.wait_for("unsub-3", t, |m| m["op"] == "unsubscribed" && m["id"] == 3);
    // Must succeed immediately without EBUSY/EPERM on Windows.
    fs::remove_dir_all(&burst_dir).expect("rmdir burst_dir after unsubscribe");

    sidecar.shutdown();
    let _ = fs::remove_dir_all(Path::new(&root));
}

#[test]
fn delivery_canary_proves_healthy_when_configured() {
    let root = unique_temp_dir("canary");
    let canary_dir = root.join("canary");
    let watch_dir = root.join("watched");
    fs::create_dir_all(&canary_dir).unwrap();
    fs::create_dir_all(&watch_dir).unwrap();

    let canary_str = canary_dir.to_string_lossy().into_owned();
    let mut sidecar = TestSidecar::spawn_with_env(&[("ORCA_WATCHER_CANARY_DIR", &canary_str)]);

    // Without active subscriptions, the canary stays idle and does not emit healthy early.
    assert!(
        sidecar.rx.recv_timeout(Duration::from_millis(250)).is_err(),
        "canary must stay idle before any subscription is active"
    );

    sidecar.send(json!({
        "op": "subscribe",
        "id": 1,
        "dir": watch_dir.to_string_lossy(),
        "opts": {},
        "delivery": { "includeDirectoryMetadata": false, "maxEventsPerBatch": 512 }
    }));
    let mut got_subscribed = false;
    let mut got_healthy = false;
    let deadline = Instant::now() + Duration::from_secs(15);
    while !got_subscribed || !got_healthy {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let msg = sidecar.wait_for("sub-1 or canary-healthy", remaining, |m| {
            (m["op"] == "subscribed" && m["id"] == 1)
                || (m["op"] == "delivery-health" && m["state"] == "healthy")
        });
        if msg["op"] == "subscribed" && msg["id"] == 1 {
            got_subscribed = true;
        }
        if msg["op"] == "delivery-health" && msg["state"] == "healthy" {
            got_healthy = true;
        }
    }

    sidecar.shutdown();
    // Must succeed immediately without locked handles on Windows.
    fs::remove_dir_all(&canary_dir).expect("rmdir canary_dir after shutdown");
    let _ = fs::remove_dir_all(&root);
}
