use crate::{database_read, point_read};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::fs::File;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::os::fd::{FromRawFd, OwnedFd, RawFd};
use std::path::Path;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Mutex;
use std::time::Duration;

const JOURNAL_READER_REPLY_BYTE_LIMIT: usize = 64 * 1024 * 1024;
const IDLE_SHRINK_TIMEOUT: Duration = Duration::from_secs(30);
const READER_COUNT: usize = 4;
pub const UNSUPPORTED_ERROR_CODE: &str = "ORCA_RUST_UNSUPPORTED";

pub enum ReadError {
    Unsupported,
    Sqlite(rusqlite::Error),
    Message(String),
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

    let channel = File::from(channel);
    serve(
        &db_path,
        BufReader::new(channel.try_clone()?),
        BufWriter::new(channel),
    )
}

fn open_wal_readonly(db_path: &str) -> Result<Connection, ReadError> {
    if !Path::new(db_path).exists() {
        return Err(ReadError::Message(format!(
            "unable to open database file: {db_path}"
        )));
    }
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(Duration::from_millis(5_000))?;
    conn.execute_batch("PRAGMA cache_size = -2048;")?;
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
    std::thread::scope(|scope| -> io::Result<()> {
        let mut senders = Vec::with_capacity(READER_COUNT);
        for conn in connections {
            let (sender, receiver) = mpsc::sync_channel::<Value>(64);
            senders.push(sender);
            let writer = &writer;
            scope.spawn(move || {
                let mut shrunk = false;
                loop {
                    match receiver.recv_timeout(IDLE_SHRINK_TIMEOUT) {
                        Ok(message) => {
                            shrunk = false;
                            if send_reply(&conn, &message, writer).is_err() {
                                break;
                            }
                        }
                        Err(RecvTimeoutError::Timeout) => {
                            if !shrunk {
                                let _ = conn.execute_batch("PRAGMA shrink_memory;");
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
                if sender.send(message).is_err() {
                    break;
                }
            }
        }
        Ok(())
    })?;
    Ok(())
}

fn send_reply(conn: &Connection, message: &Value, writer: &Mutex<impl Write>) -> io::Result<()> {
    let Some(id) = message["id"].as_i64() else {
        return Ok(());
    };
    let operation = &message["operation"];
    let reply = match handle_operation(conn, operation) {
        Ok(value) => value_with_id(id, value),
        Err(err) => json!({
            "type": "failed",
            "id": id,
            "error": failure_json(&err),
        }),
    };

    let mut bytes = serde_json::to_vec(&reply)?;
    if reply["result"]["kind"] != "records-snapshot"
        && bytes.len() > JOURNAL_READER_REPLY_BYTE_LIMIT
    {
        let reply_type = reply["type"].as_str().unwrap_or("unknown");
        let oversized = json!({
            "type": "failed",
            "id": id,
            "error": {
                "name": "Error",
                "message": format!("journal read reply ({reply_type}) exceeds {JOURNAL_READER_REPLY_BYTE_LIMIT} bytes")
            }
        });
        bytes = serde_json::to_vec(&oversized)?;
    }
    bytes.push(b'\n');
    let mut writer = writer
        .lock()
        .map_err(|_| io::Error::other("journal reply writer lock poisoned"))?;
    writer.write_all(&bytes)?;
    writer.flush()
}

fn handle_operation(conn: &Connection, operation: &Value) -> Result<Value, ReadError> {
    match operation["kind"].as_str() {
        Some("database") => {
            let result = database_read::read_database(conn, &operation["operation"])?;
            Ok(json!({ "type": "database", "result": result }))
        }
        Some("point") => point_read::read_point(conn, &operation["request"]),
        Some("domain-history") => {
            let frame = crate::domain_history::read_domain_history_frame(
                conn,
                &operation["request"],
                operation.get("work"),
            )?;
            let mut map = serde_json::Map::new();
            map.insert("type".to_owned(), json!("page"));
            if let Some(obj) = frame.as_object() {
                for (k, v) in obj {
                    map.insert(k.clone(), v.clone());
                }
            }
            Ok(Value::Object(map))
        }
        Some("import-state") => point_read::import_state(conn, operation),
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
            "message": "This operation requires the Node journal reader.",
            "code": UNSUPPORTED_ERROR_CODE,
        }),
        ReadError::Message(message) => json!({
            "name": "Error",
            "message": message,
        }),
        ReadError::Sqlite(sqlite_err) => {
            if let Some(ffi) = sqlite_err.sqlite_error() {
                json!({
                    "name": "Error",
                    "message": sqlite_err.to_string(),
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
