use crate::claude_text::{decoded_part, field, first_prompt, normalized, parts};
use crate::claude_transcript::{date, Session, Transcript, RECORD_LIMIT};
use crate::opencode2::{columns, db_open};
use crate::provider_transcript::tokens;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

pub fn without_database_copies(files: &mut Vec<Transcript>, databases: &[PathBuf]) {
    if files.is_empty() {
        return;
    }
    let mut stored = HashSet::new();
    for path in databases {
        let Ok(db) = db_open(path) else { continue };
        // Only session_v2 is read natively; v1 rows must not hide their JSON copies.
        if !columns(&db, "session_v2").is_ok_and(|fields| {
            ["id", "time_created", "time_updated"]
                .iter()
                .all(|key| fields.contains(*key))
        }) {
            continue;
        }
        let Ok(mut select) = db.prepare("SELECT id FROM session_v2") else {
            continue;
        };
        let Ok(rows) = select.query_map([], |row| row.get::<_, String>(0)) else {
            continue;
        };
        stored.extend(rows.flatten());
    }
    files.retain(|file| {
        !file
            .path
            .file_stem()
            .and_then(|name| name.to_str())
            .is_some_and(|id| stored.contains(id))
    });
}

/// The `time_updated` of a completed v1-to-v2 import, as Node reads it from `kv`.
fn v1_migration_completed_at(db: &rusqlite::Connection) -> Option<i64> {
    let fields = columns(db, "kv").ok()?;
    if !["key", "value", "time_updated"]
        .iter()
        .all(|key| fields.contains(*key))
    {
        return None;
    }
    let (value, updated): (String, i64) = db
        .query_row(
            "SELECT value, time_updated FROM kv WHERE key = 'migration.v1-v2' LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok()?;
    let parsed: Value = serde_json::from_str(&value).ok()?;
    (parsed["phase"] == "completed").then_some(updated)
}

/// Node lists v1 `session` rows; this scanner does not, so their presence needs Node.
pub fn has_v1_sessions(databases: &[PathBuf]) -> bool {
    databases.iter().any(|path| {
        let Ok(db) = db_open(path) else { return false };
        let has = |table: &str, keys: &[&str]| {
            columns(&db, table).is_ok_and(|fields| keys.iter().all(|key| fields.contains(*key)))
        };
        let times = ["time_created", "time_updated"];
        if !has("session", &times) {
            return false;
        }
        let mut filter = String::new();
        for key in ["parent_id", "time_archived"] {
            if has("session", &[key]) {
                filter.push_str(&format!(" AND {key} IS NULL"));
            }
        }
        if has("session_v2", &times) {
            filter.push_str(" AND NOT EXISTS (SELECT 1 FROM session_v2 v WHERE v.id = session.id)");
        }
        if let Some(migrated_at) = v1_migration_completed_at(&db) {
            filter.push_str(&format!(
                " AND (time_created > {migrated_at} OR time_updated > {migrated_at})"
            ));
        }
        db.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM session WHERE 1=1{filter})"),
            [],
            |row| row.get(0),
        )
        .unwrap_or(false)
    })
}

fn read_json(path: &Path) -> io::Result<Value> {
    serde_json::from_reader(File::open(path)?.take(RECORD_LIMIT as u64)).map_err(io::Error::other)
}

fn directory(path: &Path) -> impl Iterator<Item = (String, Value)> {
    fs::read_dir(path)
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            if !name.ends_with(".json") {
                return None;
            }
            let record = read_json(&entry.path()).ok()?;
            record.is_object().then_some((name, record))
        })
}

fn open_code_time(value: &Value) -> Option<chrono::DateTime<chrono::Utc>> {
    value
        .as_f64()
        .and_then(|ms| chrono::DateTime::from_timestamp_millis(ms as i64))
        .or_else(|| date(value))
}

fn message_content(root: &Path, name: &str, message: &Value) -> Value {
    if !message["content"].is_null() {
        return message["content"].clone();
    }
    let key = name.strip_suffix(".json").unwrap_or(name);
    let mut records: Vec<_> = directory(&root.join("part").join(key)).collect();
    records.sort_by(|left, right| left.0.cmp(&right.0));
    Value::Array(records.into_iter().map(|(_, record)| record).collect())
}

fn has_text(content: &Value) -> bool {
    parts(content)
        .filter_map(decoded_part)
        .any(|text| !text.trim().is_empty())
}

pub fn read(file: &Transcript, full: bool, session: &mut Session<'_>) -> io::Result<(usize, bool)> {
    let bytes = fs::metadata(&file.path)?.len() as usize;
    let record = read_json(&file.path)?;
    if !record.is_object() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    if let Some(id) = field(&record["id"]) {
        session.id = id.to_owned();
    }
    session.title = field(&record["title"]).and_then(|title| normalized([title], 96));
    session.cwd = field(&record["directory"]).map(str::to_owned);
    session.timeline(open_code_time(&record["time"]["created"]));
    session.timeline(open_code_time(&record["time"]["updated"]));
    let Some(root) = file
        .path
        .parent()
        .and_then(Path::parent)
        .filter(|p| p.ends_with("session"))
        .and_then(Path::parent)
    else {
        return Ok((bytes, false));
    };
    if Path::new(&session.id)
        .file_name()
        .and_then(|name| name.to_str())
        != Some(session.id.as_str())
    {
        return Ok((bytes, false));
    }
    let mut messages: Vec<_> = directory(&root.join("message").join(&session.id)).collect();
    messages.sort_by_cached_key(|(name, message)| {
        (
            open_code_time(&message["time"]["created"])
                .map_or(i64::MAX, |at| at.timestamp_millis()),
            name.clone(),
        )
    });
    let mut tail = HashMap::new();
    if session.sink.is_none() && !full {
        let mut visible = 0;
        for (index, (name, message)) in messages.iter().enumerate().rev() {
            if visible > 5 || tail.len() >= 100 {
                break;
            }
            if matches!(field(&message["role"]), Some("user" | "assistant")) {
                let content = message_content(root, name, message);
                visible += usize::from(has_text(&content));
                tail.insert(index, content);
            }
        }
    }
    for (index, (name, message)) in messages.into_iter().enumerate() {
        let Some(role @ ("user" | "assistant")) = field(&message["role"]) else {
            continue;
        };
        session.count += 1;
        let at = open_code_time(&message["time"]["created"]);
        session.timeline(at);
        if role == "user" && session.title.is_none() {
            session.title = field(&message["summary"]["title"])
                .or_else(|| field(&message["summary"]["body"]))
                .map(str::to_owned);
        }
        if let Some(model) =
            field(&message["model"]["modelID"]).or_else(|| field(&message["modelID"]))
        {
            session.model = Some(model.to_owned());
        }
        session.tokens += tokens(&message["tokens"]);
        let content = if session.sink.is_some() || full && role == "user" && session.first.is_none()
        {
            message_content(root, &name, &message)
        } else {
            tail.remove(&index)
                .unwrap_or_else(|| message["content"].clone())
        };
        if full && role == "user" && session.first.is_none() {
            session.first = first_prompt(&content);
        }
        let fallback =
            field(&message["summary"]["body"]).or_else(|| field(&message["summary"]["title"]));
        if !has_text(&content) && session.sink.is_none() {
            session.preview(role, &json!(fallback), at);
        } else {
            session.preview(role, &content, at);
        }
    }
    Ok((bytes, false))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v1_database_rows_keep_their_json_copies() -> Result<(), Box<dyn std::error::Error>> {
        let path = std::env::temp_dir().join(format!("opencode-{}.db", uuid::Uuid::new_v4()));
        rusqlite::Connection::open(&path)?.execute_batch(
            "CREATE TABLE session(id TEXT,time_created INTEGER,time_updated INTEGER); INSERT INTO session VALUES('ses',1,2);",
        )?;
        let mut files = vec![Transcript {
            path: PathBuf::from("/storage/session/p/ses.json"),
            modified: std::time::SystemTime::UNIX_EPOCH,
            agent: "opencode",
            root: None,
            revision: None,
        }];
        without_database_copies(&mut files, std::slice::from_ref(&path));
        assert!(has_v1_sessions(std::slice::from_ref(&path)));
        rusqlite::Connection::open(&path)?.execute_batch(
            "CREATE TABLE session_v2(id TEXT,time_created INTEGER,time_updated INTEGER); INSERT INTO session_v2 VALUES('ses',1,2);",
        )?;
        assert!(!has_v1_sessions(std::slice::from_ref(&path)));
        fs::remove_file(path)?;
        assert_eq!(files.len(), 1);
        Ok(())
    }

    #[test]
    fn v1_rows_older_than_a_completed_migration_do_not_need_node(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let path = std::env::temp_dir().join(format!("opencode-{}.db", uuid::Uuid::new_v4()));
        rusqlite::Connection::open(&path)?.execute_batch(
            "CREATE TABLE session(id TEXT,time_created INTEGER,time_updated INTEGER);
             INSERT INTO session VALUES('old',10,20);
             CREATE TABLE kv(key TEXT,value TEXT,time_updated INTEGER);
             INSERT INTO kv VALUES('migration.v1-v2','{\"phase\":\"completed\"}',100);",
        )?;
        assert!(!has_v1_sessions(std::slice::from_ref(&path)));
        rusqlite::Connection::open(&path)?
            .execute_batch("INSERT INTO session VALUES('new',10,200);")?;
        assert!(has_v1_sessions(std::slice::from_ref(&path)));
        fs::remove_file(path)?;
        Ok(())
    }
}
