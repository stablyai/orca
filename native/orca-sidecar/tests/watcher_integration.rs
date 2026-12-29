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
fn entries_mode_reports_any_direct_child_and_the_removed_folder() {
    let root = unique_temp_dir("entries");
    let dir = root.join("inbox");
    fs::create_dir_all(dir.join("nested")).unwrap();
    let mut sidecar = TestSidecar::spawn();
    let t = Duration::from_secs(12);
    sidecar.send(json!({
        "op": "subscribe",
        "id": 1,
        "dir": dir.to_string_lossy(),
        "opts": { "mode": "entries" }
    }));
    sidecar.wait_for("subscribed", t, |m| m["op"] == "subscribed" && m["id"] == 1);
    thread::sleep(Duration::from_millis(120));

    fs::write(dir.join("nested/deep.json"), "x").unwrap();
    fs::write(dir.join("a.json"), "v1").unwrap();
    let mut saw_nested = false;
    sidecar.wait_for("create", t, |m| {
        saw_nested |= has_event(m, 1, "/deep.json", None);
        has_event(m, 1, "/a.json", None)
    });
    thread::sleep(Duration::from_millis(80));
    while let Ok(m) = sidecar.rx.try_recv() {
        saw_nested |= has_event(&m, 1, "/deep.json", None);
    }
    fs::write(dir.join("a.json"), "v2 longer").unwrap();
    sidecar.wait_for("update", t, |m| {
        saw_nested |= has_event(m, 1, "/deep.json", None);
        has_event(m, 1, "/a.json", None)
    });
    fs::remove_file(dir.join("a.json")).unwrap();
    sidecar.wait_for("delete", t, |m| {
        saw_nested |= has_event(m, 1, "/deep.json", None);
        has_event(m, 1, "/a.json", Some("delete"))
    });
    assert!(!saw_nested);

    fs::remove_dir_all(&dir).unwrap();
    sidecar.wait_for("root removed", t, |m| m["op"] == "watch-error" && m["id"] == 1);
    sidecar.shutdown();
    let _ = fs::remove_dir_all(&root);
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

fn collect_for(sidecar: &TestSidecar, window: Duration) -> Vec<Value> {
    let deadline = Instant::now() + window;
    let mut seen = Vec::new();
    while let Ok(msg) = sidecar
        .rx
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
    {
        seen.push(msg);
    }
    seen
}

fn event_lines(msgs: &[Value], id: u64) -> usize {
    msgs.iter()
        .filter(|m| m["op"] == "events" && m["id"] == id)
        .count()
}

/// Windows loader worker threads come and go on their own; there the folder delete proves release.
fn thread_count(pid: u32) -> usize {
    #[cfg(target_os = "linux")]
    return fs::read_dir(format!("/proc/{pid}/task")).unwrap().count();
    #[cfg(target_os = "macos")]
    {
        let pid = pid.to_string();
        let out = Command::new("ps")
            .args(["-M", "-p", &pid])
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).lines().count() - 1
    }
    #[cfg(windows)]
    {
        let _ = pid;
        0
    }
}

fn wait_thread_count(pid: u32, expected: usize) -> usize {
    if cfg!(windows) {
        return expected;
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let count = thread_count(pid);
        if count == expected || Instant::now() > deadline {
            return count;
        }
        thread::sleep(Duration::from_millis(50));
    }
}

fn subscribe_file(sidecar: &mut TestSidecar, id: u64, file: &Path) {
    sidecar.send(json!({
        "op": "subscribe",
        "id": id,
        "dir": file.to_string_lossy(),
        "opts": { "mode": "file" }
    }));
}

#[test]
fn file_mode_costs_one_thread_and_ignores_siblings() {
    let root = unique_temp_dir("file-mode-cost");
    let dist = root.join("dist");
    fs::create_dir_all(&dist).unwrap();
    let file = dist.join("watched.js");
    fs::write(&file, "v1").unwrap();
    let t = Duration::from_secs(10);

    let mut sidecar = TestSidecar::spawn();
    sidecar.wait_for("ready", t, |m| m["op"] == "delivery-health");
    let pid = sidecar.child.id();
    let baseline = thread_count(pid);
    subscribe_file(&mut sidecar, 1, &file);
    sidecar.wait_for("subscribed", t, |m| m["op"] == "subscribed" && m["id"] == 1);
    assert_eq!(wait_thread_count(pid, baseline + 1), baseline + 1);

    for i in 0..1_000 {
        fs::write(dist.join(format!("chunk-{i}.js")), format!("{i}")).unwrap();
    }
    let siblings = collect_for(&sidecar, Duration::from_millis(600));
    assert_eq!(event_lines(&siblings, 1), 0, "sibling writes: {siblings:?}");

    fs::write(&file, "v2").unwrap();
    sidecar.wait_for("update", t, |m| {
        has_event(m, 1, "/watched.js", Some("update"))
    });
    let after = collect_for(&sidecar, Duration::from_millis(600));
    assert_eq!(
        event_lines(&after, 1),
        0,
        "one write is one events line: {after:?}"
    );

    // Appending every 20 ms for 2 s reports while writing, at a backed-off rate.
    let mut during = Vec::new();
    let start = Instant::now();
    let mut n = 0;
    while start.elapsed() < Duration::from_secs(2) {
        n += 1;
        fs::write(&file, format!("v{n}")).unwrap();
        during.extend(collect_for(&sidecar, Duration::from_millis(20)));
    }
    let tail = collect_for(&sidecar, Duration::from_secs(2));
    let (while_writing, total) = (
        event_lines(&during, 1),
        event_lines(&during, 1) + event_lines(&tail, 1),
    );
    assert!(while_writing >= 1, "no events while writing");
    assert!(total <= 12, "{total} events lines for continuous writes");

    sidecar.send(json!({ "op": "unsubscribe", "id": 1 }));
    sidecar.wait_for("unsubscribed", t, |m| {
        m["op"] == "unsubscribed" && m["id"] == 1
    });
    assert_eq!(wait_thread_count(pid, baseline), baseline);
    fs::remove_dir_all(&dist).expect("folder is free after unsubscribe");
    sidecar.shutdown();
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn file_mode_follows_replacement_and_reports_deletion() {
    let root = unique_temp_dir("file-mode-replace");
    let dist = root.join("dist");
    fs::create_dir_all(&dist).unwrap();
    let file = dist.join("watched.js");
    fs::write(&file, "v1").unwrap();
    let t = Duration::from_secs(10);

    let mut sidecar = TestSidecar::spawn();
    sidecar.wait_for("ready", t, |m| m["op"] == "delivery-health");
    subscribe_file(&mut sidecar, 1, &dist.join("missing.js"));
    sidecar.wait_for("missing fails", t, |m| {
        m["op"] == "subscribe-failed" && m["id"] == 1
    });
    subscribe_file(&mut sidecar, 2, &file);
    sidecar.wait_for("subscribed", t, |m| m["op"] == "subscribed" && m["id"] == 2);

    for save in ["atomic-1", "atomic-2"] {
        let tmp = dist.join(format!("{save}.tmp"));
        fs::write(&tmp, save).unwrap();
        fs::rename(&tmp, &file).unwrap();
        sidecar.wait_for(save, t, |m| has_event(m, 2, "/watched.js", Some("update")));
        let extra = collect_for(&sidecar, Duration::from_millis(600));
        assert_eq!(event_lines(&extra, 2), 0, "{save}: {extra:?}");
    }
    fs::write(&file, "in place after re-arm").unwrap();
    sidecar.wait_for("in-place", t, |m| {
        has_event(m, 2, "/watched.js", Some("update"))
    });

    let moved = root.join("dist.old");
    fs::rename(&dist, &moved).expect("rename the watched file's folder");
    fs::rename(&moved, &dist).expect("rename it back");
    sidecar.drain();

    fs::remove_dir_all(&dist).expect("delete the watched file's folder");
    fs::create_dir_all(&dist).expect("recreate it while watched");
    sidecar.wait_for("delete", t, |m| {
        has_event(m, 2, "/watched.js", Some("delete"))
    });
    sidecar.wait_for("root deleted", t, |m| {
        m["op"] == "watch-error" && m["id"] == 2 && m["message"] == "File watcher root was deleted"
    });
    sidecar.shutdown();
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn unsubscribe_on_idle_watch_returns() {
    let root = unique_temp_dir("idle-unsub");
    let rec_dir = root.join("recursive");
    let git_dir = root.join("shallow");
    fs::create_dir_all(&rec_dir).unwrap();
    fs::create_dir_all(&git_dir).unwrap();

    let mut sidecar = TestSidecar::spawn();
    let t = Duration::from_secs(5);
    sidecar.wait_for("ready", t, |m| m["op"] == "delivery-health");

    sidecar.send(json!({
        "op": "subscribe",
        "id": 1,
        "dir": rec_dir.to_string_lossy(),
        "opts": {},
        "delivery": { "includeDirectoryMetadata": false, "maxEventsPerBatch": 512 }
    }));
    sidecar.send(json!({
        "op": "subscribe",
        "id": 2,
        "dir": git_dir.to_string_lossy(),
        "opts": { "mode": "shallow", "include": ["HEAD", "index"] },
        "delivery": { "includeDirectoryMetadata": false, "maxEventsPerBatch": 512 }
    }));
    let mut sub1 = false;
    let mut sub2 = false;
    while !sub1 || !sub2 {
        let msg = sidecar.wait_for("subscribed", t, |m| m["op"] == "subscribed");
        if msg["id"] == 1 {
            sub1 = true;
        } else if msg["id"] == 2 {
            sub2 = true;
        }
    }

    // Let both coalescer threads park in idle recv().
    thread::sleep(Duration::from_millis(300));

    sidecar.send(json!({ "op": "unsubscribe", "id": 1 }));
    sidecar.wait_for("unsub-1", Duration::from_secs(3), |m| {
        m["op"] == "unsubscribed" && m["id"] == 1
    });
    sidecar.send(json!({ "op": "unsubscribe", "id": 2 }));
    sidecar.wait_for("unsub-2", Duration::from_secs(3), |m| {
        m["op"] == "unsubscribed" && m["id"] == 2
    });

    fs::remove_dir_all(&rec_dir).expect("rmdir rec_dir after idle unsubscribe");
    fs::remove_dir_all(&git_dir).expect("rmdir git_dir after idle unsubscribe");
    sidecar.shutdown();
    let _ = fs::remove_dir_all(&root);
}
