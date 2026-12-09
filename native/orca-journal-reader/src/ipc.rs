use crate::fork_prepare::{ForkPreparation, ForkSession};
use crate::legacy_import::{compare_legacy_chat, prepare_conversion, ConversionSession};
use crate::legacy_proof::legacy_proof_reply;
use crate::legacy_restore::source_corruption_or_refusal_tag;
use crate::legacy_storage::{measure_conversion_storage, open_original, OriginalConnection};
use crate::reader_timing::{SnapshotTimer, WalGap};
use crate::{database_read, point_read};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::os::fd::{FromRawFd, OwnedFd, RawFd};
use std::path::Path;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Mutex,
};
use std::time::Duration;

const JOURNAL_READER_REPLY_BYTE_LIMIT: usize = 64 * 1024 * 1024;
const IDLE_SHRINK_TIMEOUT: Duration = Duration::from_secs(30);
const READER_COUNT: usize = 4;
pub const UNSUPPORTED_ERROR_CODE: &str = "ORCA_RUST_UNSUPPORTED";

pub enum ReadError {
    Unsupported,
    Sqlite(rusqlite::Error),
    Message(String),
    NotIndexed,
    Refusal {
        name: &'static str,
        code: &'static str,
        details: Value,
        message: &'static str,
    },
}

struct LaneState {
    conn: Connection,
    fork: Option<ForkSession>,
    original_path: Option<String>,
    original: Option<OriginalConnection>,
    conversions: HashMap<i64, ConversionSession>,
    wal_gap: WalGap,
    timer: SnapshotTimer,
}

impl From<rusqlite::Error> for ReadError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Sqlite(error)
    }
}

pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    let fd = std::env::var("NODE_CHANNEL_FD")?.parse::<RawFd>()?;
    if fd < 3 || std::env::var("NODE_CHANNEL_SERIALIZATION_MODE")? != "json" {
        return Err("The journal reader requires Node's JSON IPC channel.".into());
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

    let db_path = std::env::args()
        .nth(1)
        .ok_or("journal SQL reader requires a database path")?;
    let original_path = std::env::args().nth(2);

    let channel = File::from(channel);
    serve(
        &db_path,
        original_path.as_deref(),
        BufReader::new(channel.try_clone()?),
        BufWriter::new(channel),
    )
}

fn open_wal_readonly(db_path: &str) -> Result<Connection, ReadError> {
    if !Path::new(db_path).exists() {
        return Err(ReadError::Message(format!(
            "SQLite database does not exist: {db_path}"
        )));
    }
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(Duration::from_millis(5_000))?;
    conn.set_prepared_statement_cache_capacity(256);
    conn.execute_batch("PRAGMA cache_size = -1536;")?;
    let mode: String = conn.pragma_query_value(None, "journal_mode", |row| row.get(0))?;
    if !mode.eq_ignore_ascii_case("wal") {
        return Err(ReadError::Message(
            "journal SQL reader requires WAL mode".to_string(),
        ));
    }
    Ok(conn)
}

fn serve(
    db_path: &str,
    original_path: Option<&str>,
    reader: impl BufRead + Send + 'static,
    mut writer: impl Write + Send,
) -> Result<(), Box<dyn std::error::Error>> {
    let connections = (0..READER_COUNT)
        .map(|_| open_wal_readonly(db_path))
        .collect::<Result<Vec<_>, _>>();
    let connections = match connections {
        Ok(connections) => connections,
        Err(err) => {
            let reply = json!({ "type": "failed", "error": failure_json(&err) });
            send_value(&mut writer, &reply)?;
            return Ok(());
        }
    };

    send_value(&mut writer, &json!({ "type": "ready" }))?;
    let writer = Mutex::new(writer);
    let original_path = original_path.map(str::to_owned);
    let generations: [AtomicUsize; READER_COUNT] = std::array::from_fn(|_| AtomicUsize::new(0));
    std::thread::scope(|scope| -> io::Result<()> {
        let mut senders = Vec::with_capacity(READER_COUNT);
        for (conn, generation) in connections.into_iter().zip(&generations) {
            let (sender, receiver) = mpsc::channel::<(usize, Value)>();
            senders.push(sender);
            let writer = &writer;
            let orig_path = original_path.clone();
            let wal_gap = WalGap::new(db_path);
            scope.spawn(move || {
                let mut state = LaneState {
                    conn,
                    fork: None,
                    original_path: orig_path,
                    original: None,
                    conversions: HashMap::new(),
                    wal_gap,
                    timer: SnapshotTimer::default(),
                };
                let mut bytes = Vec::new();
                let mut shrunk = false;
                let mut active_generation = 0;
                loop {
                    match receiver.recv_timeout(IDLE_SHRINK_TIMEOUT) {
                        Ok((requested_generation, message)) => {
                            if requested_generation != generation.load(Ordering::Acquire) {
                                continue;
                            }
                            if active_generation != requested_generation {
                                state.conversions.clear();
                                state.timer = SnapshotTimer::default();
                                state.original = None;
                                if let Some(mut fork) = state.fork.take() {
                                    if fork.preparation.close(&state.conn).is_err() {
                                        std::process::exit(1);
                                    }
                                }
                                active_generation = requested_generation;
                            }
                            if message["type"] == "reset-lane" {
                                continue;
                            }
                            shrunk = false;
                            if send_reply(&mut state, &message, &mut bytes, writer).is_err() {
                                break;
                            }
                        }
                        Err(RecvTimeoutError::Timeout) => {
                            if !shrunk && state.fork.is_none() && state.conversions.is_empty() {
                                bytes = Vec::new();
                                shrink_idle_connection(&state.conn);
                                if let Some(orig) = &state.original {
                                    shrink_idle_connection(&orig.conn);
                                }
                                release_idle_allocator_pages();
                                shrunk = true;
                            }
                        }
                        Err(RecvTimeoutError::Disconnected) => break,
                    }
                }
            });
        }

        for line in reader.lines() {
            let line = line?;
            let Ok(message) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if message["type"].as_str() == Some("shutdown") {
                break;
            }
            let lane = message["lane"].as_u64().unwrap_or(0) as usize;
            if let Some(sender) = senders.get(lane) {
                let generation = &generations[lane];
                let current = if message["type"] == "reset-lane" {
                    generation.fetch_add(1, Ordering::AcqRel) + 1
                } else {
                    generation.load(Ordering::Acquire)
                };
                if sender.send((current, message)).is_err() {
                    break;
                }
            }
        }
        Ok(())
    })?;
    Ok(())
}

fn shrink_idle_connection(conn: &Connection) {
    conn.flush_prepared_statement_cache();
    let _ = conn.execute_batch("PRAGMA shrink_memory;");
}

fn release_idle_allocator_pages() {
    #[cfg(target_os = "macos")]
    {
        unsafe extern "C" {
            fn malloc_zone_pressure_relief(zone: *mut libc::c_void, goal: usize) -> usize;
        }
        // SAFETY: A null zone requests pressure relief from all zones. A zero goal releases all reclaimable pages.
        unsafe { malloc_zone_pressure_relief(std::ptr::null_mut(), 0) };
    }
}

fn send_reply(
    state: &mut LaneState,
    message: &Value,
    bytes: &mut Vec<u8>,
    writer: &Mutex<impl Write>,
) -> io::Result<()> {
    let Some(id) = message["id"].as_i64() else {
        return Ok(());
    };
    let operation = &message["operation"];
    if state.fork.is_none() && operation["kind"] != "conversion-release" {
        state.wal_gap.wait();
    }
    state.timer.start(operation);
    let result = if state.fork.is_none()
        && operation["kind"] == "database"
        && operation["operation"]["kind"] == "records"
    {
        // Record sets are exempt from the cap, as in Node's isRecordSetReply.
        match crate::record_snapshot::RecordReply::read(&state.conn, id) {
            Ok(reply) => {
                bytes.clear();
                serde_json::to_writer(&mut *bytes, &reply)?;
                drop(reply);
                state.timer.attach(bytes, false);
                return write_reply(bytes, writer);
            }
            Err(error) => Err(error.into()),
        }
    } else {
        handle_operation(state, id, operation)
    };
    let reply = match result {
        Ok(value) => value_with_id(id, value),
        Err(err) => {
            let kind = operation["kind"].as_str().unwrap_or("");
            let mut retire = kind == "fork-prepare";
            if let Some(mut fork) = state.fork.take() {
                match fork.preparation.close(&state.conn) {
                    Ok(()) if !retire => state.fork = Some(fork),
                    Err(_) => retire = true,
                    Ok(()) => {}
                }
            }
            let mut err_val = failure_json(&err);
            if matches!(kind, "conversion-prepare" | "conversion-storage") {
                if let Some(tag) = source_corruption_or_refusal_tag(&err) {
                    if let Some(o) = err_val.as_object_mut() {
                        o.insert("sourceContent".to_owned(), json!(tag));
                    }
                }
            }
            if retire {
                json!({ "type": "failed", "id": id, "retire": true, "error": err_val })
            } else {
                json!({ "type": "failed", "id": id, "error": err_val })
            }
        }
    };

    bytes.clear();
    serde_json::to_writer(&mut *bytes, &reply)?;
    limit_reply(bytes, id, || reply["type"].as_str().unwrap_or("unknown"))?;
    let ends_fork = matches!(reply["type"].as_str(), Some("failed" | "released"))
        || (reply["type"] == "fork-next"
            && reply["result"]["kind"] == "progress"
            && reply["result"]["sourceReleased"] == true);
    drop(reply);
    state.timer.attach(bytes, ends_fork);
    write_reply(bytes, writer)
}

fn limit_reply<'a>(
    bytes: &mut Vec<u8>,
    id: i64,
    reply_type: impl FnOnce() -> &'a str,
) -> io::Result<()> {
    if bytes.len() > JOURNAL_READER_REPLY_BYTE_LIMIT {
        let reply_type = reply_type();
        let oversized = json!({
            "type": "failed",
            "id": id,
            "error": {
                "name": "Error",
                "message": format!("journal read reply ({reply_type}) exceeds {JOURNAL_READER_REPLY_BYTE_LIMIT} bytes")
            }
        });
        *bytes = serde_json::to_vec(&oversized)?;
    }
    Ok(())
}

fn write_reply(bytes: &mut Vec<u8>, writer: &Mutex<impl Write>) -> io::Result<()> {
    bytes.push(b'\n');
    let mut writer = writer
        .lock()
        .map_err(|_| io::Error::other("journal reply writer lock poisoned"))?;
    writer.write_all(bytes)?;
    writer.flush()?;
    if bytes.capacity() > 256 * 1024 {
        *bytes = Vec::new();
    }
    Ok(())
}

fn handle_operation(state: &mut LaneState, id: i64, operation: &Value) -> Result<Value, ReadError> {
    let kind = operation["kind"].as_str().unwrap_or("");
    if state.fork.is_some() && !kind.starts_with("fork-") {
        return Err(ReadError::Message(
            "fork reader is exclusively reserved".to_owned(),
        ));
    }
    match operation["kind"].as_str() {
        Some("fork-prepare") => {
            if state.fork.is_some() || !state.conversions.is_empty() {
                return Err(ReadError::Message(
                    "fork reader reservation is not exclusive".to_owned(),
                ));
            }
            let preparation = ForkPreparation::new(&state.conn, &operation["input"])?;
            state.fork = Some(ForkSession { id, preparation });
            Ok(json!({ "type": "fork-prepared" }))
        }
        Some("fork-next") => {
            let prep_id = operation["preparationId"].as_i64();
            let Some(fork) = state.fork.as_mut() else {
                return Err(ReadError::Message(
                    "fork reader preparation is no longer available".to_owned(),
                ));
            };
            if Some(fork.id) != prep_id {
                return Err(ReadError::Message(
                    "fork reader preparation is no longer available".to_owned(),
                ));
            }
            let result = fork.preparation.next(&state.conn)?;
            Ok(json!({ "type": "fork-next", "result": result }))
        }
        Some("fork-release") => {
            let prep_id = operation["preparationId"].as_i64();
            if state.fork.as_ref().map(|f| f.id) != prep_id {
                return Err(ReadError::Message(
                    "fork reader preparation is no longer available".to_owned(),
                ));
            }
            if let Some(mut fork) = state.fork.take() {
                fork.preparation.close(&state.conn)?;
            }
            Ok(json!({ "type": "released" }))
        }
        Some("database") => {
            let result = database_read::read_database(&state.conn, &operation["operation"])?;
            let mut reply = json!({ "type": "database" });
            reply["result"] = result;
            Ok(reply)
        }
        Some("point") => point_read::read_point(&state.conn, &operation["request"]),
        Some("domain-history") => {
            let mut frame = crate::domain_history::read_domain_history_frame(
                &state.conn,
                &operation["request"],
                operation.get("work"),
            )?;
            frame["type"] = json!("page");
            Ok(frame)
        }
        Some("import-state") => point_read::import_state(&state.conn, operation),
        Some("legacy-proof") => {
            let orig = open_original(&mut state.original, state.original_path.as_deref());
            legacy_proof_reply(orig, &state.conn, &operation["cursor"])
        }
        Some("legacy-compare") => {
            let sid = operation["sessionId"].as_str().unwrap_or("");
            let orig_res = open_original(&mut state.original, state.original_path.as_deref());
            let result = compare_legacy_chat(orig_res, &state.conn, sid)?;
            Ok(json!({ "type": "legacy-compare", "result": result }))
        }
        Some("conversion-prepare") => {
            let sid = operation["sessionId"].as_str().unwrap_or("");
            let orig = open_original(&mut state.original, state.original_path.as_deref())?;
            if let Some((header, conv)) = prepare_conversion(orig, &state.conn, sid)? {
                state.conversions.insert(id, conv);
                Ok(json!({ "type": "prepared", "conversion": header }))
            } else {
                Ok(json!({ "type": "prepared", "conversion": Value::Null }))
            }
        }
        Some("conversion-page") => {
            let cid = operation["conversionId"].as_i64().unwrap_or(-1);
            let Some(conv) = state.conversions.get_mut(&cid) else {
                return Err(ReadError::Message(
                    "journal conversion reader is no longer available".to_owned(),
                ));
            };
            let page = conv.next_page();
            if page.is_none() {
                state.conversions.remove(&cid);
            }
            Ok(json!({ "type": "rows", "page": page.unwrap_or(Value::Null) }))
        }
        Some("conversion-release") => {
            if let Some(cid) = operation["conversionId"].as_i64() {
                state.conversions.remove(&cid);
            }
            Ok(json!({ "type": "released" }))
        }
        Some("conversion-storage") => {
            let sid = operation["sessionId"].as_str();
            let sized_at = operation["sizedAt"].as_str();
            let orig = open_original(&mut state.original, state.original_path.as_deref())?;
            let orig_name = state.original_path.as_deref().unwrap_or("");
            let storage = measure_conversion_storage(orig_name, orig, &state.conn, sid, sized_at)?;
            Ok(json!({ "type": "conversion-storage", "storage": storage }))
        }
        _ => Err(ReadError::Unsupported),
    }
}

fn value_with_id(id: i64, mut value: Value) -> Value {
    if let Some(obj) = value.as_object_mut() {
        obj.insert("id".to_string(), json!(id));
    }
    value
}

fn send_value(writer: &mut impl Write, message: &Value) -> io::Result<()> {
    serde_json::to_writer(&mut *writer, message)?;
    writer.write_all(b"\n")?;
    writer.flush()
}

fn failure_json(error: &ReadError) -> Value {
    match error {
        ReadError::Unsupported => json!({
            "name": "Error",
            "message": "Unsupported journal reader operation.",
            "code": UNSUPPORTED_ERROR_CODE,
        }),
        ReadError::Message(message) => json!({
            "name": "Error",
            "message": message,
        }),
        ReadError::NotIndexed => json!({
            "name": "JournalWindowNotIndexed",
            "message": "journal window needs the whole conversation",
        }),
        ReadError::Refusal {
            name,
            code,
            details,
            message,
        } => json!({
            "name": name,
            "message": code,
            "refusal": {
                "code": code,
                "message": message,
                "details": details,
            },
        }),
        ReadError::Sqlite(sqlite_err) => {
            if let Some(ffi) = sqlite_err.sqlite_error() {
                json!({
                    "name": "Error",
                    "message": match sqlite_err {
                        rusqlite::Error::SqliteFailure(_, Some(message)) => message.clone(),
                        _ => sqlite_err.to_string(),
                    },
                    "code": "ERR_SQLITE_ERROR",
                    "errcode": ffi.extended_code,
                })
            } else {
                json!({
                    "name": "Error",
                    "message": sqlite_err.to_string(),
                })
            }
        }
    }
}
