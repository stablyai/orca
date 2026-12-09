use crate::claude_index::{open, ClaudeIndex, SearchResult};
use crate::claude_scan::{first_prompt, subagents, ClaudeScanner, UNSUPPORTED};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::os::fd::{FromRawFd, OwnedFd, RawFd};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex, TryLockError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const PROTOCOL: u64 = 2;
const STARTUP_SCAN_GRACE: Duration = Duration::from_millis(150);
const RECONCILE_INTERVAL: Duration = Duration::from_secs(20);
pub const CANCELLED: &str = "This operation was aborted";

pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    let fd = std::env::var("NODE_CHANNEL_FD")?.parse::<RawFd>()?;
    if fd < 3 || std::env::var("NODE_CHANNEL_SERIALIZATION_MODE")? != "json" {
        return Err("The scanner requires Node's JSON IPC channel.".into());
    }

    // SAFETY: fcntl copies the inherited descriptor; the child owns only the returned copy here.
    let copy = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 3) };
    if copy == -1 {
        return Err(io::Error::last_os_error().into());
    }
    // SAFETY: F_DUPFD_CLOEXEC returned a live descriptor owned by this process.
    let channel = unsafe { OwnedFd::from_raw_fd(copy) };
    // SAFETY: the descriptor was inherited from the spawning parent and duplicated above.
    drop(unsafe { OwnedFd::from_raw_fd(fd) });

    // SAFETY: copy is open for the lifetime of channel; fcntl reads and updates its flags.
    let flags = unsafe { libc::fcntl(copy, libc::F_GETFL) };
    // SAFETY: copy is open and F_SETFL accepts the integer returned by F_GETFL.
    if flags == -1 || unsafe { libc::fcntl(copy, libc::F_SETFL, flags & !libc::O_NONBLOCK) } == -1 {
        return Err(io::Error::last_os_error().into());
    }

    let channel = File::from(channel);
    serve(
        BufReader::new(channel.try_clone()?),
        BufWriter::new(channel),
        Arc::default(),
    )
}

fn serve(
    reader: impl BufRead + Send + 'static,
    writer: impl Write + Send + 'static,
    scan_in_progress: Arc<Mutex<()>>,
) -> Result<(), Box<dyn std::error::Error>> {
    let (lines, incoming) = mpsc::sync_channel(16);
    let (roots_out, roots_in) = mpsc::sync_channel(2);
    let roots_in = Arc::new(Mutex::new(roots_in));
    let writer = Arc::new(Mutex::new(writer));
    let pending = Arc::new(Mutex::new(HashMap::<i64, bool>::new()));
    let read_pending = Arc::clone(&pending);
    std::thread::spawn(move || {
        for line in reader.lines() {
            let message = match line {
                Ok(line) => match serde_json::from_str::<Value>(&line) {
                    Ok(message) => message,
                    Err(_) => continue,
                },
                Err(error) => {
                    let _ = lines.send(Err(error));
                    break;
                }
            };
            if let Some(id) = message["id"].as_i64() {
                match message["type"].as_str() {
                    Some("sessionSearchRoots") => {
                        let _ = roots_out.try_send((id, message["roots"].clone()));
                        continue;
                    }
                    Some("cancel") => {
                        if let Some(cancelled) =
                            read_pending.lock().expect("pending requests").get_mut(&id)
                        {
                            *cancelled = true;
                        }
                        continue;
                    }
                    Some("request") => {
                        read_pending
                            .lock()
                            .expect("pending requests")
                            .insert(id, false);
                    }
                    _ => {}
                }
            }
            if lines.send(Ok(message)).is_err() {
                break;
            }
        }
    });
    let mut initialized = false;
    let mut read_db: Option<rusqlite::Connection> = None;
    let mut index_tx: Option<mpsc::Sender<IndexCmd>> = None;
    let mut last_status = Arc::new(Mutex::new(unavailable_search_status(false)));
    let mut search_epoch = 0;
    let mut search_cutoff = None;
    let mut search_enabled = false;
    let mut search_database: Option<String> = None;
    let mut indexer: Option<JoinHandle<()>> = None;
    // Scans run on their own lane so search requests are answered while one is in progress.
    let (lane, jobs) = mpsc::channel::<Value>();
    let scan_lane = {
        let writer = Arc::clone(&writer);
        let pending = Arc::clone(&pending);
        let scan_in_progress = Arc::clone(&scan_in_progress);
        std::thread::spawn(move || scan_jobs(jobs, &writer, &pending, &scan_in_progress))
    };
    while let Ok(line) = incoming.recv() {
        let message = line?;
        let mut start_search_init: Option<Value> = None;
        let reply = match message["type"].as_str() {
            Some("init") => {
                if initialized || message["protocol"].as_u64() != Some(PROTOCOL) {
                    break;
                }
                let _ = lane.send(message.clone());
                search_database = database_path(&message["sessionSearch"]);
                search_enabled = message["sessionSearch"]["settings"]["enabled"] == true;
                if search_enabled {
                    start_search_init = Some(message["sessionSearch"].clone());
                }
                initialized = true;
                json!({"type": "ready", "protocol": PROTOCOL, "pid": std::process::id()})
            }
            _ if !initialized => continue,
            Some("shutdown") => break,
            Some("invalidate") => {
                let _ = lane.send(message.clone());
                Value::Null
            }
            Some("request") => {
                let Some(id) = message["id"].as_i64() else {
                    continue;
                };
                let operation = &message["operation"];
                let cancelled = pending.lock().expect("pending requests").get(&id) == Some(&true);
                if cancelled {
                    finish(&pending, id, error(id, CANCELLED))
                } else {
                    match operation.as_str() {
                        Some("scan" | "titles") => {
                            let _ = lane.send(message.clone());
                            Value::Null
                        }
                        Some("searchReconcile" | "searchClear") if read_db.is_some() => {
                            let tx = index_tx.as_ref().expect("configured index_tx");
                            let (done_tx, done_rx) = mpsc::channel();
                            let _ = tx.send(if operation == "searchClear" {
                                IndexCmd::Clear(done_tx)
                            } else {
                                IndexCmd::ReconcileSync(done_tx)
                            });
                            let operation = operation.clone();
                            answer_later(&writer, &pending, id, move || {
                                let value = done_rx
                                    .recv()
                                    .unwrap_or_else(|e| Err(e.to_string()))
                                    .map(|_| Value::Null)
                                    .map_err(Into::into);
                                search_reply(id, &operation, value)
                            });
                            Value::Null
                        }
                        // Clearing must delete the stored text even after search was turned off.
                        Some("searchClear") if search_database.is_some() => {
                            let path = search_database.clone().expect("search database");
                            let retired = indexer.take();
                            let operation = operation.clone();
                            answer_later(&writer, &pending, id, move || {
                                if let Some(retired) = retired {
                                    let _ = retired.join();
                                }
                                search_reply(
                                    id,
                                    &operation,
                                    remove_database(&path).map(|_| Value::Null),
                                )
                            });
                            Value::Null
                        }
                        other => {
                            let answer = match other {
                                Some("searchSessions") => match &read_db {
                                    Some(db) => search_reply(
                                        id,
                                        operation,
                                        crate::search_query::search(
                                            db,
                                            &message["request"],
                                            &message["hostScope"],
                                            search_cutoff,
                                        ),
                                    ),
                                    None => result(
                                        id,
                                        operation,
                                        json!({
                                            "kind": "unavailable",
                                            "reason": if search_enabled { "not-ready" } else { "disabled" }
                                        }),
                                    ),
                                },
                                Some("searchStatus") => result(
                                    id,
                                    operation,
                                    if read_db.is_some() {
                                        last_status.lock().expect("status").clone()
                                    } else {
                                        unavailable_search_status(search_enabled)
                                    },
                                ),
                                Some("searchReconcile") => {
                                    if search_enabled {
                                        publish_search_state(
                                            &writer,
                                            &last_status,
                                            search_epoch,
                                            true,
                                        );
                                    }
                                    result(id, operation, Value::Null)
                                }
                                Some("searchClear") => {
                                    error(id, "Agent Session History search is not available.")
                                }
                                Some("subagents") => {
                                    reply(id, operation, subagents(&message["request"]))
                                }
                                Some("firstPrompt") => {
                                    reply(id, operation, first_prompt(&message["request"]))
                                }
                                _ => error(id, "Unknown scanner operation."),
                            };
                            finish(&pending, id, answer)
                        }
                    }
                }
            }
            Some("sessionSearch") => {
                if let Some(tx) = index_tx.take() {
                    let _ = tx.send(IndexCmd::Shutdown);
                }
                read_db = None;
                search_database = database_path(&message["init"]);
                search_enabled = message["init"]["settings"]["enabled"] == true;
                if search_enabled {
                    start_search_init = Some(message["init"].clone());
                } else {
                    continue;
                }
                Value::Null
            }
            _ => continue,
        };
        if !reply.is_null() {
            send(&writer, &reply)?;
        }
        if let Some(init_val) = start_search_init {
            search_epoch = init_val["epoch"].as_u64().unwrap_or(search_epoch + 1);
            let epoch = search_epoch;
            // Node keeps scans running and reports search as not ready when its index cannot open.
            // A fresh cell per open: a superseded indexer keeps writing its own cell.
            last_status = Arc::new(Mutex::new(unavailable_search_status(true)));
            let opened = open(&init_val).and_then(|idx| Ok((open(&init_val)?.db, idx)));
            let (ro, mut idx) = match opened {
                Ok(opened) => opened,
                Err(error) => {
                    eprintln!("Session search index unavailable: {error}");
                    publish_search_state(&writer, &last_status, epoch, true);
                    continue;
                }
            };
            search_cutoff = idx.cutoff;
            read_db = Some(ro);
            let (tx, rx) = mpsc::channel::<IndexCmd>();
            index_tx = Some(tx);
            let status_ref = Arc::clone(&last_status);
            if let Ok(s) = idx.status() {
                *status_ref.lock().expect("status") = s;
            }
            publish_search_state(&writer, &status_ref, epoch, false);
            let roots_in = Arc::clone(&roots_in);
            let writer = Arc::clone(&writer);
            let scan_in_progress = Arc::clone(&scan_in_progress);
            indexer = Some(std::thread::spawn(move || {
                let mut interval = STARTUP_SCAN_GRACE;
                loop {
                    let command = rx.recv_timeout(interval);
                    interval = RECONCILE_INTERVAL;
                    match command {
                        Err(RecvTimeoutError::Timeout) => {
                            // Let the startup list read finish before the background index reads the same files.
                            // Never block here: a queued searchReconcile would outlive the parent's deadline.
                            if matches!(scan_in_progress.try_lock(), Err(TryLockError::WouldBlock))
                            {
                                interval = STARTUP_SCAN_GRACE;
                                continue;
                            }
                            {
                                let mut s = status_ref.lock().expect("status");
                                if let Some(obj) = s.as_object_mut() {
                                    obj.insert("phase".to_string(), json!("indexing"));
                                }
                            }
                            publish_search_state(&writer, &status_ref, epoch, false);
                            let _ = refresh_roots(&writer, &mut idx, &roots_in);
                            if idx.needs_node() {
                                let _ = send(&writer, &needs_node_message());
                                continue;
                            }
                            let _ = idx.reconcile();
                            if let Ok(s) = idx.status() {
                                *status_ref.lock().expect("status") = s;
                            }
                            publish_search_state(&writer, &status_ref, epoch, true);
                        }
                        Ok(IndexCmd::ReconcileSync(done)) => {
                            {
                                let mut s = status_ref.lock().expect("status");
                                if let Some(obj) = s.as_object_mut() {
                                    obj.insert("phase".to_string(), json!("indexing"));
                                }
                            }
                            publish_search_state(&writer, &status_ref, epoch, false);
                            let _ = refresh_roots(&writer, &mut idx, &roots_in);
                            if idx.needs_node() {
                                // The parent replays the unanswered request on the Node scanner.
                                let _ = send(&writer, &needs_node_message());
                                let _ = done.send(Err(UNSUPPORTED.into()));
                                continue;
                            }
                            let res = idx.reconcile().map_err(|e| e.to_string());
                            if let Ok(s) = idx.status() {
                                *status_ref.lock().expect("status") = s;
                            }
                            publish_search_state(&writer, &status_ref, epoch, true);
                            let _ = done.send(res);
                        }
                        Ok(IndexCmd::Clear(done)) => {
                            let res = idx.clear().map_err(|e| e.to_string());
                            if let Ok(s) = idx.status() {
                                *status_ref.lock().expect("status") = s;
                            }
                            publish_search_state(&writer, &status_ref, epoch, true);
                            let _ = done.send(res);
                        }
                        Ok(IndexCmd::Shutdown) | Err(RecvTimeoutError::Disconnected) => break,
                    }
                }
            }));
        }
    }
    if let Some(tx) = index_tx.take() {
        let _ = tx.send(IndexCmd::Shutdown);
    }
    drop(lane);
    let _ = scan_lane.join();
    Ok(())
}

fn unavailable_search_status(enabled: bool) -> Value {
    json!({
        "enabled": enabled,
        "phase": "idle",
        "filesIndexed": 0,
        "filesDue": 0,
        "filesFailed": 0,
        "degradedRoots": [],
        "lastReconcileAt": null,
        "lastSweepCompletedAt": null,
        "generation": 0
    })
}

type Pending = Mutex<HashMap<i64, bool>>;

fn finish(pending: &Pending, id: i64, answer: Value) -> Value {
    if pending.lock().expect("pending requests").remove(&id) == Some(true) {
        error(id, CANCELLED)
    } else {
        answer
    }
}

fn answer_later(
    writer: &Arc<Mutex<impl Write + Send + 'static>>,
    pending: &Arc<Pending>,
    id: i64,
    wait: impl FnOnce() -> Value + Send + 'static,
) {
    let writer = Arc::clone(writer);
    let pending = Arc::clone(pending);
    std::thread::spawn(move || {
        let answer = wait();
        let _ = send(&writer, &finish(&pending, id, answer));
    });
}

fn database_path(init: &Value) -> Option<String> {
    init["databasePath"].as_str().map(str::to_owned)
}

fn remove_database(path: &str) -> SearchResult<()> {
    for suffix in ["", "-wal", "-shm"] {
        match std::fs::remove_file(format!("{path}{suffix}")) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
            _ => {}
        }
    }
    Ok(())
}

fn scan_jobs(
    jobs: Receiver<Value>,
    writer: &Mutex<impl Write>,
    pending: &Pending,
    scan_in_progress: &Mutex<()>,
) {
    let mut scanner = ClaudeScanner::default();
    for message in jobs {
        let reply = match message["type"].as_str() {
            Some("init") => {
                scanner.configure_cache(&message["sessionParseCache"]);
                scanner.invalidate(&message["pendingInvalidations"]);
                continue;
            }
            Some("invalidate") => {
                scanner.invalidate(&message["paths"]);
                json!({"type": "invalidated", "generation": message["generation"]})
            }
            _ => {
                let id = message["id"].as_i64().unwrap_or_default();
                let operation = &message["operation"];
                let cancelled =
                    || pending.lock().expect("pending requests").get(&id) == Some(&true);
                let answer = if cancelled() {
                    error(id, CANCELLED)
                } else if operation == "titles" {
                    reply(id, operation, scanner.titles(&message["requests"]))
                } else {
                    let _scan = scan_in_progress.lock().expect("active scan");
                    let options = &message["options"];
                    let max_partial = if options["unlimited"] == true {
                        500
                    } else {
                        options["limit"]
                            .as_u64()
                            .filter(|limit| *limit > 0)
                            .unwrap_or(500)
                            .min(500)
                    } as usize;
                    let started = Instant::now();
                    let mut last_flush: Option<Instant> = None;
                    let mut partial = Vec::new();
                    let mut emitted = HashSet::new();
                    let scanned = scanner.scan(
                        options,
                        cancelled,
                        |work| {
                            if !cancelled() {
                                let _ = send(writer, &json!({"type":"progress","id":id,"work":work}));
                            }
                        },
                        |session| {
                            if cancelled() {
                                return;
                            }
                            if let Some(key) = session["id"].as_str() {
                                if emitted.len() < max_partial && emitted.insert(key.to_owned()) {
                                    partial.push(session.clone());
                                }
                            }
                            let flush = match last_flush {
                                Some(at) => partial.len() >= 25 || at.elapsed() >= Duration::from_millis(250),
                                None => started.elapsed() >= Duration::from_millis(150),
                            };
                            if flush && !partial.is_empty() {
                                let _ = send(writer, &json!({"type":"partialSessions","id":id,"sessions":std::mem::take(&mut partial)}));
                                last_flush = Some(Instant::now());
                            }
                        },
                    );
                    match scanned {
                        Ok((value, rows)) => {
                            for sessions in rows.chunks(200) {
                                if cancelled() {
                                    break;
                                }
                                let page = json!({"type":"sessions","id":id,"sessions":sessions});
                                if send(writer, &page).is_err() {
                                    return;
                                }
                            }
                            result(id, operation, value)
                        }
                        Err(message) => error(id, message),
                    }
                };
                finish(pending, id, answer)
            }
        };
        if send(writer, &reply).is_err() {
            break;
        }
    }
}

enum IndexCmd {
    ReconcileSync(mpsc::Sender<Result<(), String>>),
    Clear(mpsc::Sender<Result<(), String>>),
    Shutdown,
}

fn refresh_roots(
    writer: &Mutex<impl Write>,
    index: &mut ClaudeIndex,
    roots: &Mutex<Receiver<(i64, Value)>>,
) -> Result<(), Box<dyn std::error::Error>> {
    static NEXT_ROOT_REQUEST: AtomicI64 = AtomicI64::new(1);
    let roots = roots.lock().expect("root answers");
    let id = NEXT_ROOT_REQUEST.fetch_add(1, Ordering::Relaxed);
    send(writer, &json!({"type":"sessionSearchRoots","id":id}))?;
    let deadline = Instant::now() + Duration::from_secs(2);
    while let Ok((answer, options)) =
        roots.recv_timeout(deadline.saturating_duration_since(Instant::now()))
    {
        if answer == id {
            index.update_roots(options);
            break;
        }
    }
    Ok(())
}

fn search_reply(id: i64, operation: &Value, value: SearchResult<Value>) -> Value {
    match value {
        Ok(value) => result(id, operation, value),
        Err(_) => error(id, "Could not search sessions"),
    }
}

fn publish_search_state(writer: &Mutex<impl Write>, status: &Mutex<Value>, epoch: u64, idle: bool) {
    let mut status = status.lock().expect("status").clone();
    if !idle {
        status["phase"] = json!("indexing");
    }
    let _ = send(
        writer,
        &json!({"type":"searchState","idle":idle,"status":status,"epoch":epoch}),
    );
}

fn send(writer: &Mutex<impl Write>, message: &Value) -> Result<(), Box<dyn std::error::Error>> {
    let mut writer = writer.lock().expect("IPC writer");
    serde_json::to_writer(&mut *writer, message)?;
    writer.write_all(b"\n")?;
    writer.flush()?;
    Ok(())
}

fn reply(id: i64, operation: &Value, value: Result<Value, &'static str>) -> Value {
    match value {
        Ok(value) => result(id, operation, value),
        Err(message) => error(id, message),
    }
}

fn result(id: i64, operation: &Value, value: Value) -> Value {
    json!({"type": "result", "id": id, "operation": operation, "value": value})
}

fn needs_node_message() -> Value {
    json!({"type": "needsNode"})
}

fn error(id: i64, message: &str) -> Value {
    if message == UNSUPPORTED {
        return needs_node_message();
    }
    json!({"type": "error", "id": id, "message": message, "retryable": true})
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::UnixStream;

    fn isolate_provider_homes(home: &std::path::Path) {
        std::env::set_var("HOME", home);
        std::env::set_var("XDG_DATA_HOME", home.join("xdg"));
        std::env::set_var("DEVIN_HOME", home.join("devin"));
    }

    #[test]
    fn search_requests_do_not_wait_and_clear_works_while_disabled() {
        let home = std::env::temp_dir().join(format!("orca-ipc-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&home).unwrap();
        let database = home.join("index.db");
        isolate_provider_homes(&home);
        let (client, server) = UnixStream::pair().unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let reader = BufReader::new(server.try_clone().unwrap());
        let running = std::thread::spawn(move || {
            serve(reader, server, Arc::default()).map_err(|e| e.to_string())
        });
        let mut answers = BufReader::new(client.try_clone().unwrap()).lines();
        let say = |message: Value| {
            writeln!(&client, "{message}").unwrap();
        };
        let mut next_result = || loop {
            let message: Value = serde_json::from_str(&answers.next().unwrap().unwrap()).unwrap();
            assert_ne!(message["type"], "error", "{message}");
            if message["type"] == "result" {
                return message;
            }
        };
        let mut roots = json!({"claudeProjectsDir":home,"opencodeDbPaths":[]});
        for (_, key, _) in crate::provider_transcript::FILE_PROVIDERS {
            roots[key] = json!(home.join("none"));
        }
        let search = |enabled: bool| json!({"databasePath":database,"roots":roots,"settings":{"enabled":enabled}});
        say(json!({"type":"init","protocol":PROTOCOL,"sessionSearch":search(true)}));
        // The unanswered roots request keeps this reconcile busy for two seconds.
        say(json!({"type":"request","id":1,"operation":"searchReconcile"}));
        say(json!({"type":"request","id":2,"operation":"searchStatus"}));
        assert_eq!(next_result()["id"], 2);
        assert_eq!(next_result()["id"], 1);
        assert!(database.exists());
        say(json!({"type":"sessionSearch","init":search(false)}));
        say(json!({"type":"request","id":3,"operation":"searchClear"}));
        assert_eq!(next_result()["id"], 3);
        assert!(!database.exists());
        say(json!({"type":"shutdown"}));
        running.join().unwrap().unwrap();
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn reconcile_on_an_unavailable_index_settles_search() {
        let home = std::env::temp_dir().join(format!("orca-ipc-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&home).unwrap();
        isolate_provider_homes(&home);
        let (client, server) = UnixStream::pair().unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let reader = BufReader::new(server.try_clone().unwrap());
        let running = std::thread::spawn(move || {
            serve(reader, server, Arc::default()).map_err(|e| e.to_string())
        });
        let mut answers = BufReader::new(client.try_clone().unwrap()).lines();
        let say = |message: Value| writeln!(&client, "{message}").unwrap();
        let mut next = |kind: &str| loop {
            let message: Value = serde_json::from_str(&answers.next().unwrap().unwrap()).unwrap();
            if message["type"] == kind {
                return message;
            }
        };
        let mut roots = json!({"claudeProjectsDir":home,"opencodeDbPaths":[]});
        for (_, key, _) in crate::provider_transcript::FILE_PROVIDERS {
            roots[key] = json!(home.join("none"));
        }
        let database = home.join("index-is-a-directory");
        std::fs::create_dir_all(&database).unwrap();
        say(json!({"type":"init","protocol":PROTOCOL,"sessionSearch":{
            "databasePath":database,"roots":roots,"settings":{"enabled":true},"epoch":4}}));
        assert_eq!(next("searchState")["idle"], true);
        say(json!({"type":"request","id":1,"operation":"searchReconcile"}));
        let settled = next("searchState");
        assert_eq!(settled["idle"], true);
        assert_eq!(settled["epoch"], 4);
        assert_eq!(next("result")["id"], 1);
        say(json!({"type":"shutdown"}));
        running.join().unwrap().unwrap();
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn indexer_stays_responsive_during_a_scan_and_hands_v1_stores_to_node() {
        let home = std::env::temp_dir().join(format!("orca-ipc-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&home).unwrap();
        isolate_provider_homes(&home);
        let v1 = home.join("opencode.db");
        rusqlite::Connection::open(&v1)
            .unwrap()
            .execute_batch("CREATE TABLE session(id TEXT,time_created INTEGER,time_updated INTEGER); INSERT INTO session VALUES('ses',1,2);")
            .unwrap();
        let (client, server) = UnixStream::pair().unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let reader = BufReader::new(server.try_clone().unwrap());
        let busy = Arc::new(Mutex::new(()));
        let scan = busy.lock().unwrap();
        let shared = Arc::clone(&busy);
        let running =
            std::thread::spawn(move || serve(reader, server, shared).map_err(|e| e.to_string()));
        let mut answers = BufReader::new(client.try_clone().unwrap()).lines();
        let say = |message: Value| writeln!(&client, "{message}").unwrap();
        let mut next = |kind: &str| loop {
            let message: Value = serde_json::from_str(&answers.next().unwrap().unwrap()).unwrap();
            if message["type"] == kind {
                return message;
            }
        };
        let mut roots = json!({"claudeProjectsDir":home,"opencodeDbPaths":[]});
        for (_, key, _) in crate::provider_transcript::FILE_PROVIDERS {
            roots[key] = json!(home.join("none"));
        }
        say(json!({"type":"init","protocol":PROTOCOL,"sessionSearch":{
            "databasePath":home.join("index.db"),"roots":roots,"settings":{"enabled":true}}}));
        std::thread::sleep(STARTUP_SCAN_GRACE * 3);
        say(json!({"type":"request","id":1,"operation":"searchReconcile"}));
        assert_eq!(next("result")["id"], 1);
        drop(scan);
        roots["opencodeDbPaths"] = json!([v1]);
        say(json!({"type":"request","id":2,"operation":"scan","options":roots}));
        next("needsNode");
        say(json!({"type":"request","id":3,"operation":"searchReconcile"}));
        let asked = next("sessionSearchRoots")["id"].clone();
        say(json!({"type":"sessionSearchRoots","id":asked,"roots":roots}));
        next("needsNode");
        say(json!({"type":"shutdown"}));
        running.join().unwrap().unwrap();
        std::fs::remove_dir_all(home).unwrap();
    }
}
