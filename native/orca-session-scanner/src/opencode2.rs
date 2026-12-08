use crate::claude_text::{first_prompt, normalized, trim};
use crate::claude_transcript::{iso, quote, MessageSink, Session, Transcript};
use chrono::{DateTime, Utc};
use regex::Regex;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const MAX_ROW_BYTES: i64 = 10 * 1024 * 1024;

fn db_name(path: &Path) -> bool {
    static PATTERN: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^opencode(?:-[a-z0-9_.-]+)?\.db$").unwrap());
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| PATTERN.is_match(name))
}

pub(crate) fn db_open(path: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_millis(100))?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA cache_size=-512;")?;
    Ok(db)
}

pub(crate) fn columns(db: &Connection, table: &str) -> rusqlite::Result<HashSet<String>> {
    db.prepare("SELECT name FROM pragma_table_info(?1)")?
        .query_map([table], |row| row.get(0))?
        .collect()
}

fn mtimes(updated: f64, created: f64) -> (f64, SystemTime) {
    let ms = if updated > 0.0 { updated } else { created };
    let dur = Duration::try_from_secs_f64(ms.abs() / 1000.0).unwrap_or_default();
    let time = if ms < 0.0 {
        UNIX_EPOCH.checked_sub(dur)
    } else {
        UNIX_EPOCH.checked_add(dur)
    };
    (ms, time.unwrap_or(UNIX_EPOCH))
}

struct Listed {
    id: String,
    modified: SystemTime,
    // `None` when the table has no directory column.
    directory: Option<Option<String>>,
}

/// Newest first; `None` when the database cannot be enumerated in full.
fn listed(path: &Path) -> Option<Vec<Listed>> {
    let db = db_open(path).ok()?;
    let fields = columns(&db, "session_v2").ok()?;
    if !["id", "time_created", "time_updated"]
        .iter()
        .all(|key| fields.contains(*key))
    {
        return None;
    }
    let updated = "CASE WHEN time_updated > 0 THEN time_updated ELSE time_created END";
    let mut filter = String::new();
    for key in ["parent_id", "time_archived"] {
        if fields.contains(key) {
            filter.push_str(&format!(" AND {key} IS NULL"));
        }
    }
    let scoped = fields.contains("directory");
    let directory = if scoped { "directory" } else { "NULL" };
    let mut query = db.prepare(&format!("SELECT id, time_created, time_updated, {directory} FROM session_v2 WHERE 1=1 {filter} ORDER BY {updated} DESC")).ok()?;
    let rows = query
        .query_map([], |row| {
            let (_, modified) = mtimes(row.get::<_, Option<f64>>(2)?.unwrap_or(0.0), row.get(1)?);
            Ok(Listed {
                id: row.get(0)?,
                modified,
                directory: scoped.then(|| row.get(3).ok().flatten()),
            })
        })
        .ok()?
        .collect::<rusqlite::Result<_>>()
        .ok();
    rows
}

pub fn discover(paths: &[PathBuf]) -> Vec<Transcript> {
    collect(paths, usize::MAX, |_| true).0
}

/// Sessions plus the databases whose listing succeeded and was non-empty: the only proof a missing row is gone.
pub fn discover_enumerated(paths: &[PathBuf]) -> (Vec<Transcript>, HashSet<PathBuf>) {
    collect(paths, usize::MAX, |_| true)
}

/// Newest `limit` in-scope sessions of each database, filtered before the limit.
pub fn discover_scoped(
    paths: &[PathBuf],
    limit: usize,
    in_scope: impl Fn(&str) -> bool,
) -> Vec<Transcript> {
    collect(paths, limit, |row| {
        row.directory
            .as_ref()
            .is_none_or(|directory| directory.as_deref().is_some_and(&in_scope))
    })
    .0
}

/// Keeps discovery order: the first sighting of an ID holds its slot, a newer duplicate replaces it there.
fn collect(
    paths: &[PathBuf],
    limit: usize,
    keep: impl Fn(&Listed) -> bool,
) -> (Vec<Transcript>, HashSet<PathBuf>) {
    let mut sessions: Vec<Transcript> = Vec::new();
    let mut slot = HashMap::<String, usize>::new();
    let mut enumerated = HashSet::new();
    for path in paths.iter().filter(|path| db_name(path)) {
        let Some(rows) = listed(path) else { continue };
        if !rows.is_empty() {
            enumerated.insert(path.clone());
        }
        for Listed { id, modified, .. } in rows.into_iter().filter(&keep).take(limit) {
            let transcript = Transcript {
                path: PathBuf::from(format!("{}#{id}", path.display())),
                modified,
                agent: "opencode2",
                root: None,
                revision: None,
            };
            match slot.get(&id) {
                Some(&at) => {
                    if modified > sessions[at].modified {
                        sessions[at] = transcript;
                    }
                }
                None => {
                    slot.insert(id, sessions.len());
                    sessions.push(transcript);
                }
            }
        }
    }
    (sessions, enumerated)
}

pub fn db_paths(options: &Value) -> Vec<PathBuf> {
    if let Some(paths) = options["opencodeDbPaths"].as_array() {
        return paths
            .iter()
            .filter_map(Value::as_str)
            .map(PathBuf::from)
            .collect();
    }
    let primary = options["opencodeStorageDir"]
        .as_str()
        .and_then(|path| Path::new(path).parent().map(Path::to_owned))
        .or_else(|| {
            std::env::var_os("XDG_DATA_HOME").map(|data| PathBuf::from(data).join("opencode"))
        })
        .or_else(|| {
            std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share/opencode"))
        });
    let mut paths: Vec<_> = primary
        .into_iter()
        .chain(
            options["opencodeAccountDataDirs"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(PathBuf::from),
        )
        .flat_map(|directory| fs::read_dir(directory).into_iter().flatten().flatten())
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .map(|entry| entry.path())
        .filter(|path| db_name(path))
        .collect();
    paths.sort();
    paths.dedup();
    paths
}

pub fn reference<'a>(path: &'a Path, explicit_id: Option<&str>) -> Option<(&'a Path, String)> {
    let path = path.to_str()?;
    let (database, id) = path
        .rsplit_once('#')
        .map_or_else(|| explicit_id.map(|id| (path, id)), Some)?;
    (!id.is_empty() && db_name(Path::new(database))).then(|| (Path::new(database), id.to_owned()))
}

fn date(ms: f64) -> Option<DateTime<Utc>> {
    (ms.is_finite() && ms > 0.0)
        .then(|| DateTime::from_timestamp_millis(ms as i64))
        .flatten()
}

fn full_prompt(data: &Value) -> Option<String> {
    let text = if let Some(text) = data["text"].as_str() {
        text.to_owned()
    } else if let Some(parts) = data["text"].as_array() {
        parts
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        data["content"]
            .as_array()?
            .iter()
            .filter(|part| part["type"] == "text")
            .filter_map(|part| part["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n")
    };
    first_prompt(&json!(text))
}

pub fn parse(path: &Path, explicit_id: Option<&str>, host: &str, full: bool) -> io::Result<Value> {
    let Some((database, id)) = reference(path, explicit_id) else {
        return Ok(Value::Null);
    };
    parse_row(database, &id, host, full).map_err(io::Error::other)
}

fn session_parts(
    db: &Connection,
    session: &str,
    message: &str,
    data: &mut Value,
) -> rusqlite::Result<()> {
    if !data["content"].as_array().is_some_and(Vec::is_empty) {
        return Ok(());
    }
    let fields = columns(db, "session_part")?;
    if ![
        "session_id",
        "message_id",
        "data",
        "ordinal",
        "time_updated",
    ]
    .iter()
    .all(|key| fields.contains(*key))
    {
        return Ok(());
    }
    let mut query = db.prepare_cached("SELECT CASE WHEN length(CAST(data AS BLOB)) <= ?3 THEN data END FROM session_part WHERE session_id=?1 AND message_id=?2 ORDER BY ordinal")?;
    let mut rows = query.query(rusqlite::params![session, message, MAX_ROW_BYTES])?;
    let mut items = Vec::new();
    let mut bytes = 0;
    while let Some(row) = rows.next()? {
        let Some(raw) = row.get::<_, Option<String>>(0)? else {
            return Ok(());
        };
        bytes += raw.len() as i64;
        if bytes > MAX_ROW_BYTES {
            return Ok(());
        }
        if let Ok(part) = serde_json::from_str::<Value>(&raw) {
            items.push(part);
        }
    }
    if !items.is_empty() {
        data["content"] = items.into();
    }
    Ok(())
}

pub fn capture(path: &Path, emit: &mut MessageSink<'_>) -> io::Result<()> {
    let Some((database, id)) = reference(path, None) else {
        return Ok(());
    };
    let mut read = || -> rusqlite::Result<()> {
        let db = db_open(database)?;
        let mut query = db.prepare("SELECT id,type,CASE WHEN length(CAST(data AS BLOB)) <= ?2 THEN data END,time_created FROM session_message WHERE session_id=?1 AND type IN ('user','assistant','tool') ORDER BY time_created,seq")?;
        let mut rows = query.query(rusqlite::params![id, MAX_ROW_BYTES])?;
        while let Some(row) = rows.next()? {
            let role: String = row.get(1)?;
            let Some(data) = row.get::<_, Option<String>>(2)? else {
                continue;
            };
            let mut data: Value = serde_json::from_str(&data).unwrap_or_default();
            if role == "assistant" {
                session_parts(&db, &id, &row.get::<_, String>(0)?, &mut data)?;
            }
            let content = if let Some(items) = data["content"].as_array() {
                Value::Array(items.iter().flat_map(|item| {
                    if item["type"] == "tool" {
                        let state = &item["state"];
                        vec![
                            json!({"type":"tool_use","name":item["name"],"input":state["input"]}),
                            json!({"type":"tool_result","content":state["content"]}),
                        ]
                    } else {
                        vec![item.clone()]
                    }
                }).collect())
            } else {
                data["text"].clone()
            };
            if !crate::claude_transcript::emit_content(
                &role,
                &content,
                date(row.get(3)?).map(iso).as_deref(),
                emit,
            ) {
                break;
            }
        }
        Ok(())
    };
    read().map_err(io::Error::other)
}

fn parse_row(database: &Path, id: &str, host: &str, full: bool) -> rusqlite::Result<Value> {
    let db = db_open(database)?;
    let fields = columns(&db, "session_v2")?;
    if !["id", "time_created", "time_updated"]
        .iter()
        .all(|key| fields.contains(*key))
    {
        return Ok(Value::Null);
    }
    let project = |field: &str| {
        if fields.contains(field) {
            format!("s.{field}")
        } else {
            "NULL".to_owned()
        }
    };
    let messages = columns(&db, "session_message")?;
    let countable = messages.contains("session_id") && messages.contains("type");
    let count = if countable {
        "(SELECT count(*) FROM session_message m WHERE m.session_id=s.id AND m.type IN ('user','assistant'))"
    } else {
        "0"
    };
    let statement = format!("SELECT s.time_created,s.time_updated,{},{},{},{},{},{},{count} FROM session_v2 s WHERE s.id=?1",
        project("title"), project("directory"), project("model"), project("tokens_input"),
        project("tokens_output"), project("tokens_reasoning"));
    let found = db
        .query_row(&statement, [id], |row| {
            let created = row.get::<_, f64>(0)?;
            let updated = row.get::<_, Option<f64>>(1)?.unwrap_or(0.0);
            let (_, modified) = mtimes(updated, created);
            let file = Transcript {
                path: database.to_owned(),
                modified,
                agent: "opencode2",
                root: None,
                revision: None,
            };
            let mut session = Session::new(&file);
            session.id = id.to_owned();
            session.timeline(date(created));
            session.timeline(date(updated));
            session.title = row
                .get::<_, Option<String>>(2)?
                .and_then(|title| normalized([title.as_str()], 96));
            session.cwd = row.get(3)?;
            if let Some(model) = row.get::<_, Option<String>>(4)? {
                session.model = if model.starts_with('{') {
                    serde_json::from_str::<Value>(&model).ok().and_then(|data| {
                        data["id"]
                            .as_str()
                            .or_else(|| data["modelID"].as_str())
                            .map(str::to_owned)
                    })
                } else {
                    Some(trim(&model).to_owned()).filter(|value| !value.is_empty())
                };
            }
            session.tokens = row.get::<_, Option<f64>>(5)?.unwrap_or(0.0)
                + row.get::<_, Option<f64>>(6)?.unwrap_or(0.0)
                + row.get::<_, Option<f64>>(7)?.unwrap_or(0.0);
            session.count = row.get::<_, i64>(8)? as usize;
            Ok((file, session))
        })
        .optional()?;
    let Some((file, mut session)) = found else {
        return Ok(Value::Null);
    };
    if countable
        && ["id", "data", "time_created", "seq"]
            .iter()
            .all(|key| messages.contains(*key))
    {
        let mut query = db.prepare("SELECT type, CASE WHEN length(CAST(data AS BLOB)) <= ?2 THEN data END, time_created, id FROM session_message WHERE session_id=?1 AND type IN ('user','assistant') ORDER BY time_created DESC,seq DESC LIMIT 6")?;
        let rows = query
            .query_map(rusqlite::params![id, MAX_ROW_BYTES], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, f64>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if rows.len() > 5 {
            session.mark_preview_truncated();
        }
        for (role, data, ms, message_id) in rows.into_iter().take(5).rev() {
            let mut data: Value = data
                .and_then(|data| serde_json::from_str(&data).ok())
                .unwrap_or_default();
            if role == "assistant" {
                session_parts(&db, id, &message_id, &mut data)?;
            }
            let content = if data["content"].is_array() {
                &data["content"]
            } else {
                &data["text"]
            };
            session.preview(&role, content, date(ms));
        }
        if full {
            let data = db.query_row("SELECT CASE WHEN length(CAST(data AS BLOB)) <= ?2 THEN data END FROM session_message WHERE session_id=?1 AND type='user' ORDER BY time_created,seq LIMIT 1", rusqlite::params![id, MAX_ROW_BYTES], |row| row.get::<_, Option<String>>(0)).optional()?.flatten();
            session.first = data
                .and_then(|data| serde_json::from_str(&data).ok())
                .and_then(|data| full_prompt(&data));
        }
    }
    let command = format!("opencode2 --standalone --session {}", quote(id));
    Ok(session.finish_provider(&file, host, "opencode2", "OpenCode 2", command, None))
}
