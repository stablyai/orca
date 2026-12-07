use crate::claude_index::{open, ClaudeIndex, SearchResult};
use crate::claude_scan::{first_prompt, subagents, ClaudeScanner};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::os::fd::{FromRawFd, OwnedFd, RawFd};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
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
    )
}

fn serve(
    reader: impl BufRead + Send + 'static,
    writer: impl Write + Send + 'static,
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
    let mut scanner = ClaudeScanner::default();
    let mut read_db: Option<rusqlite::Connection> = None;
    let scan_in_progress = Arc::new(Mutex::new(()));
    let mut index_tx: Option<mpsc::Sender<IndexCmd>> = None;
    let last_status = Arc::new(Mutex::new(json!({
        "enabled": false,
        "phase": "idle",
        "filesIndexed": 0,
        "filesDue": 0,
        "filesFailed": 0,
        "degradedRoots": [],
        "lastReconcileAt": null,
        "lastSweepCompletedAt": null,
        "generation": 0
    })));
    let mut search_configured = false;
    let mut search_epoch = 0;
    while let Ok(line) = incoming.recv() {
        let message = line?;
        let mut start_search_init: Option<Value> = None;
        let reply = match message["type"].as_str() {
            Some("init") => {
                if initialized || message["protocol"].as_u64() != Some(PROTOCOL) {
                    break;
                }
                search_configured = !message["sessionSearch"].is_null();
                scanner.configure_cache(&message["sessionParseCache"]);
                if message["sessionSearch"]["settings"]["enabled"] == true {
                    start_search_init = Some(message["sessionSearch"].clone());
                }
                initialized = true;
                json!({"type": "ready", "protocol": PROTOCOL, "pid": std::process::id()})
            }
            _ if !initialized => continue,
            Some("shutdown") => break,
            Some("invalidate") => {
                scanner.invalidate(&message["paths"]);
                json!({"type": "invalidated", "generation": message["generation"]})
            }
            Some("request") => {
                let Some(id) = message["id"].as_i64() else {
                    continue;
                };
                let operation = &message["operation"];
                let cancelled =
                    || pending.lock().expect("pending requests").get(&id) == Some(&true);
                let answer = if cancelled() {
                    error(id, CANCELLED)
                } else {
                    match operation.as_str() {
                        Some(
                            "searchSessions" | "searchStatus" | "searchReconcile" | "searchClear",
                        ) if read_db.is_some() => {
                            let db = read_db.as_ref().expect("configured read_db");
                            let tx = index_tx.as_ref().expect("configured index_tx");
                            let value = match operation.as_str() {
                                Some("searchStatus") => {
                                    Ok(last_status.lock().expect("status").clone())
                                }
                                Some("searchSessions") => crate::search_query::search(
                                    db,
                                    &message["request"],
                                    &message["hostScope"],
                                ),
                                Some("searchReconcile") => {
                                    let (done_tx, done_rx) = mpsc::channel();
                                    let _ = tx.send(IndexCmd::ReconcileSync(done_tx));
                                    done_rx
                                        .recv()
                                        .unwrap_or_else(|e| Err(e.to_string()))
                                        .map(|_| Value::Null)
                                        .map_err(Into::into)
                                }
                                _ => {
                                    let (done_tx, done_rx) = mpsc::channel();
                                    let _ = tx.send(IndexCmd::Clear(done_tx));
                                    done_rx
                                        .recv()
                                        .unwrap_or_else(|e| Err(e.to_string()))
                                        .map(|_| Value::Null)
                                        .map_err(Into::into)
                                }
                            };
                            search_reply(id, operation, value)
                        }
                        Some("searchSessions") => result(
                            id,
                            operation,
                            json!({"kind": "unavailable", "reason": "disabled"}),
                        ),
                        Some("searchStatus") => result(
                            id,
                            operation,
                            json!({
                                "enabled": false,
                                "phase": "idle",
                                "filesIndexed": 0,
                                "filesDue": 0,
                                "filesFailed": 0,
                                "degradedRoots": [],
                                "lastReconcileAt": null,
                                "lastSweepCompletedAt": null,
                                "generation": 0
                            }),
                        ),
                        Some("searchReconcile") => result(id, operation, Value::Null),
                        Some("searchClear") => {
                            if search_configured {
                                result(id, operation, Value::Null)
                            } else {
                                error(id, "Agent Session History search is not available.")
                            }
                        }
                        Some("scan") => {
                            let _scan = scan_in_progress.lock().expect("active scan");
                            let mut send_error = None;
                            match scanner.scan(&message["options"], cancelled, |work| {
                                if send_error.is_none() && !cancelled() {
                                    send_error = send(
                                        &writer,
                                        &json!({"type":"progress","id":id,"work":work}),
                                    )
                                    .err();
                                }
                            }) {
                                Ok((value, rows)) => {
                                    if let Some(error) = send_error {
                                        return Err(error);
                                    }
                                    for sessions in rows.chunks(200) {
                                        if cancelled() {
                                            break;
                                        }
                                        let page =
                                            json!({"type":"sessions","id":id,"sessions":sessions});
                                        send(&writer, &page)?;
                                    }
                                    result(id, operation, value)
                                }
                                Err(message) => error(id, message),
                            }
                        }
                        Some("titles") => {
                            reply(id, operation, scanner.titles(&message["requests"]))
                        }
                        Some("subagents") => reply(id, operation, subagents(&message["request"])),
                        Some("firstPrompt") => {
                            reply(id, operation, first_prompt(&message["request"]))
                        }
                        _ => error(id, "Unknown scanner operation."),
                    }
                };
                if pending.lock().expect("pending requests").remove(&id) == Some(true) {
                    error(id, CANCELLED)
                } else {
                    answer
                }
            }
            Some("sessionSearch") => {
                if let Some(tx) = index_tx.take() {
                    let _ = tx.send(IndexCmd::Shutdown);
                }
                read_db = None;
                search_configured = true;
                if message["init"]["settings"]["enabled"] == true {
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
            let mut idx = open(&init_val)?;
            let ro = open(&init_val)?.db;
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
            std::thread::spawn(move || {
                let mut interval = STARTUP_SCAN_GRACE;
                loop {
                    let command = rx.recv_timeout(interval);
                    interval = RECONCILE_INTERVAL;
                    match command {
                        Err(RecvTimeoutError::Timeout) => {
                            // Let the startup list read finish before the background index reads the same files.
                            drop(scan_in_progress.lock().expect("active scan"));
                            {
                                let mut s = status_ref.lock().expect("status");
                                if let Some(obj) = s.as_object_mut() {
                                    obj.insert("phase".to_string(), json!("indexing"));
                                }
                            }
                            publish_search_state(&writer, &status_ref, epoch, false);
                            let _ = refresh_roots(&writer, &mut idx, &roots_in);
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
            });
        }
    }
    if let Some(tx) = index_tx.take() {
        let _ = tx.send(IndexCmd::Shutdown);
    }
    Ok(())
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

fn error(id: i64, message: &str) -> Value {
    json!({"type": "error", "id": id, "message": message, "retryable": true})
}
