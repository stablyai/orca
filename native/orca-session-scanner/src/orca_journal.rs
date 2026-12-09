use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use crate::claude_text::normalized;
use crate::claude_transcript::{iso, Session, Transcript};

use rusqlite::{params, Connection, OpenFlags};
use serde_json::{json, Value};

fn timestamp_iso(ms: i64) -> Option<String> {
    if ms <= 0 {
        return None;
    }
    chrono::DateTime::from_timestamp_millis(ms).map(iso)
}

fn normalize_title_text(s: &str) -> Option<String> {
    normalized([s], 96)
}

const FULL_FIRST_USER_PROMPT_SAFETY_LIMIT: usize = 256 * 1024;

fn extract_full_first_user_prompt_text(s: &str) -> Option<String> {
    let trimmed = s.strip_prefix('\u{feff}').unwrap_or(s).trim();
    if trimmed.is_empty() {
        return None;
    }
    let head = trimmed.chars().take(64).collect::<String>().to_lowercase();
    if head.starts_with("# agents.md instructions") || head.starts_with("<instructions>") {
        return None;
    }
    let bounded = crate::claude_text::cut(trimmed, FULL_FIRST_USER_PROMPT_SAFETY_LIMIT);
    let lower = bounded.to_lowercase();
    if lower.starts_with("<user_info>") && !lower.contains("<user_query>") {
        return None;
    }
    Some(bounded.to_owned())
}

const PREVIEW_TURNS: usize = 12;
const OPENCODE_CAPTURE_RECORD_LIMIT: usize = 20_000;
const OPENCODE_CAPTURE_TEXT_LIMIT: usize = 64 * 1024 * 1024;
const VISIBLE_MESSAGE_WHERE: &str = "session_id = ? AND epoch = ? AND hidden = 0 AND root = 1 AND kind = 'message' AND message_role IN ('user', 'assistant')";

pub fn is_orca_journal_path(path: &str) -> Option<(&str, &str)> {
    let (db_path, session_id) = path.split_once("#orca-journal:")?;
    if db_path.is_empty() || session_id.is_empty() {
        return None;
    }
    Some((db_path, session_id))
}

fn open_readonly(db_path: &Path) -> Option<Connection> {
    if !db_path.is_file() {
        return None;
    }
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(250));
    Some(conn)
}

fn table_exists(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        [name],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

fn ai_vault_agent(agent: &str) -> Option<&'static str> {
    [
        "claude",
        "codex",
        "gemini",
        "pi",
        "omp",
        "antigravity",
        "opencode",
        "opencode2",
        "cursor",
        "devin",
        "kiro",
        "copilot",
        "grok",
        "qoder",
        "codebuddy",
        "dsh",
    ]
    .into_iter()
    .find(|candidate| *candidate == agent)
}

pub fn native_covers(file: &Transcript, agent: &str, native_id: &str) -> bool {
    if file.agent != agent {
        return false;
    }
    if let Some((_, id)) = file.path.to_str().and_then(|path| path.rsplit_once('#')) {
        return id == native_id;
    }
    file.path.iter().any(|segment| segment == native_id)
        || file
            .path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.contains(native_id))
}

fn resolve_cwd(
    launch_dir: Option<&str>,
    workspace_id: Option<&str>,
    workspace_kind: Option<&str>,
    folder_paths: Option<&Value>,
) -> Option<String> {
    if let Some(dir) = launch_dir.map(str::trim).filter(|s| !s.is_empty()) {
        return Some(dir.to_string());
    }
    let id = workspace_id.map(str::trim).filter(|id| !id.is_empty())?;
    if workspace_kind == Some("folder") {
        return folder_paths
            .and_then(|paths| paths.get(id))
            .and_then(crate::claude_text::field)
            .map(str::to_owned);
    }
    let (_, path) = id.split_once("::")?;
    let path = path
        .rsplit_once("::workspace:")
        .filter(|(_, suffix)| {
            suffix.len() == 36
                && suffix
                    .bytes()
                    .all(|ch| matches!(ch, b'0'..=b'9' | b'a'..=b'f' | b'-'))
        })
        .map_or(path, |(path, _)| path);
    Some(path.to_owned())
}

#[derive(Clone)]
pub struct JournalMessage {
    pub role: String,
    pub text: String,
    pub timestamp: Option<String>,
}

fn decode_stored_message(
    conn: &Connection,
    has_tail: bool,
    session_id: &str,
    epoch: &str,
    raw: &str,
) -> Option<JournalMessage> {
    let record: Value = serde_json::from_str(raw).ok()?;
    let body = record.get("body")?.as_object()?;
    let item_id = record.get("itemId")?.as_str()?;
    let revision = record.get("revision")?.as_i64()?;
    let observed_at = record.get("observedAt")?.as_i64()?;
    if body.get("kind").and_then(Value::as_str) != Some("message") {
        return None;
    }
    let role = body.get("role").and_then(Value::as_str)?;
    if role != "user" && role != "assistant" {
        return None;
    }
    let blocks = body.get("blocks").and_then(Value::as_array)?;
    let mut texts: Vec<String> = blocks
        .iter()
        .filter_map(|b| {
            let obj = b.as_object()?;
            if obj.get("type").and_then(Value::as_str) == Some("text") {
                obj.get("text").and_then(Value::as_str).map(str::to_string)
            } else {
                None
            }
        })
        .collect();
    if has_tail && role == "assistant" && texts.len() == 1 {
        if let Ok(mut stmt) = conn.prepare(
            "SELECT text FROM journal_text_tail WHERE session_id = ? AND epoch = ? AND item_id = ? AND seq > ? ORDER BY seq ASC",
        ) {
            if let Ok(rows) = stmt.query_map(params![session_id, epoch, item_id, revision], |r| {
                r.get::<_, String>(0)
            }) {
                let suffix: String = rows.filter_map(Result::ok).collect();
                if !suffix.is_empty() {
                    texts[0].push_str(&suffix);
                }
            }
        }
    }
    let joined = texts
        .into_iter()
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    if joined.is_empty() {
        return None;
    }
    Some(JournalMessage {
        role: role.to_string(),
        text: joined,
        timestamp: timestamp_iso(observed_at),
    })
}

/// `None` when the journal cannot be enumerated in full.
pub fn discover_rows(
    db_path: &Path,
    covered: impl Fn(&str, &str) -> bool,
) -> Option<Vec<Transcript>> {
    let conn = open_readonly(db_path)?;
    if !table_exists(&conn, "agent_session_records")
        || !table_exists(&conn, "journal_chat_state")
        || !table_exists(&conn, "journal_items")
    {
        return None;
    }
    let has_meta = table_exists(&conn, "agent_session_store_meta");
    let forgotten = if has_meta {
        "AND NOT EXISTS (SELECT 1 FROM agent_session_store_meta AS m WHERE m.key = 'journal.forgotten-chat:' || r.session_id)"
    } else {
        ""
    };
    let sql = format!(
        "SELECT r.session_id, r.record_json, r.adopted_native_id, c.last_activity_at, c.last_sequence
         FROM agent_session_records AS r
         JOIN journal_chat_state AS c ON c.session_id = r.session_id
         WHERE c.epoch IS NOT NULL AND c.last_sequence > 0 {forgotten}
         AND EXISTS (SELECT 1 FROM journal_items AS i WHERE i.session_id = r.session_id AND i.epoch = c.epoch
           AND hidden = 0 AND root = 1 AND kind = 'message' AND message_role IN ('user', 'assistant')
           AND i.sequence > COALESCE((SELECT MAX(cc.sequence) FROM journal_items AS cc
             WHERE cc.session_id = r.session_id AND cc.epoch = c.epoch AND cc.hidden = 0
               AND cc.context_clear = 1), -1))
         ORDER BY c.session_id"
    );
    let mut stmt = conn.prepare(&sql).ok()?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<i64>>(3)?,
                row.get::<_, Option<i64>>(4)?,
            ))
        })
        .ok()?;
    let mut out = Vec::new();
    for row in rows {
        let row = row.ok()?;
        let (session_id, record_json, adopted_native_id, last_activity, last_sequence) = row;
        let Ok(parsed): Result<Value, _> = serde_json::from_str(&record_json) else {
            continue;
        };
        let Some(agent) = parsed["provider"].as_str().and_then(ai_vault_agent) else {
            continue;
        };
        if parsed["location"]["executionHostId"] != "local"
            || adopted_native_id
                .as_deref()
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .is_some_and(|id| covered(agent, id))
        {
            continue;
        }
        let created_at = parsed.get("createdAt").and_then(Value::as_i64).unwrap_or(0);
        let updated_at = parsed.get("updatedAt").and_then(Value::as_i64).unwrap_or(0);
        let mtime_ms = last_activity.unwrap_or(0).max(updated_at).max(created_at);
        out.push(Transcript {
            agent,
            path: PathBuf::from(format!("{}#orca-journal:{}", db_path.display(), session_id)),
            modified: UNIX_EPOCH + Duration::from_millis(mtime_ms.max(0) as u64),
            root: None,
            revision: Some(last_sequence.unwrap_or(0).max(0)),
        });
    }
    // Node groups journal rows by agent in first-seen order before its stable mtime sort.
    let mut agents: Vec<&str> = Vec::new();
    for file in &out {
        if !agents.contains(&file.agent) {
            agents.push(file.agent);
        }
    }
    out.sort_by_key(|file| agents.iter().position(|agent| *agent == file.agent));
    Some(out)
}

pub fn read_session(
    db_path: &Path,
    orca_session_id: &str,
    full_first_user_prompt: bool,
    include_all_messages: bool,
    folder_paths: Option<&Value>,
) -> Option<(Value, Vec<JournalMessage>)> {
    let conn = open_readonly(db_path)?;
    let _snapshot = conn.unchecked_transaction().ok()?;
    read_session_on(
        &conn,
        db_path,
        orca_session_id,
        full_first_user_prompt,
        include_all_messages,
        folder_paths,
    )
}

/// The session row and its full messages, read from one SQLite snapshot.
pub fn read_session_snapshot(
    db_path: &Path,
    orca_session_id: &str,
    folder_paths: Option<&Value>,
) -> Option<(Value, Vec<JournalMessage>)> {
    let conn = open_readonly(db_path)?;
    let _snapshot = conn.unchecked_transaction().ok()?;
    let (row, _) = read_session_on(&conn, db_path, orca_session_id, false, false, folder_paths)?;
    let (_, messages) =
        read_session_on(&conn, db_path, orca_session_id, false, true, folder_paths)?;
    Some((row, messages))
}

fn read_session_on(
    conn: &Connection,
    db_path: &Path,
    orca_session_id: &str,
    full_first_user_prompt: bool,
    include_all_messages: bool,
    folder_paths: Option<&Value>,
) -> Option<(Value, Vec<JournalMessage>)> {
    if !table_exists(&conn, "agent_session_records")
        || !table_exists(&conn, "journal_chat_state")
        || !table_exists(&conn, "journal_items")
    {
        return None;
    }
    let has_meta = table_exists(&conn, "agent_session_store_meta");
    let forgotten = if has_meta {
        "AND NOT EXISTS (SELECT 1 FROM agent_session_store_meta AS m WHERE m.key = 'journal.forgotten-chat:' || r.session_id)"
    } else {
        ""
    };
    let sql = format!(
        "SELECT r.record_json, r.adopted_native_id, c.epoch, c.last_activity_at
         FROM agent_session_records AS r
         JOIN journal_chat_state AS c ON c.session_id = r.session_id
         WHERE r.session_id = ? AND c.epoch IS NOT NULL {forgotten}"
    );
    let (record_json, adopted_native_id, epoch, last_activity) = conn
        .query_row(&sql, [orca_session_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<i64>>(3)?,
            ))
        })
        .ok()?;
    let parsed: Value = serde_json::from_str(&record_json).ok()?;
    let provider = parsed["provider"].as_str().and_then(ai_vault_agent)?;
    let context_floor: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(sequence), -1) FROM journal_items
             WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1",
            params![orca_session_id, &epoch],
            |row| row.get(0),
        )
        .ok()?;
    let visible = format!("{VISIBLE_MESSAGE_WHERE} AND sequence > ?");
    let count_sql = format!("SELECT COUNT(*) FROM journal_items WHERE {visible}");
    let message_count: usize = conn
        .query_row(
            &count_sql,
            params![orca_session_id, &epoch, context_floor],
            |r| r.get::<_, i64>(0),
        )
        .ok()?
        .max(0) as usize;
    if message_count == 0 {
        return None;
    }
    let location = parsed.get("location");
    let cwd = resolve_cwd(
        parsed.get("launchDirectory").and_then(Value::as_str),
        location
            .and_then(|l| l.get("workspaceId"))
            .and_then(Value::as_str),
        location
            .and_then(|l| l.get("workspaceKind"))
            .and_then(Value::as_str),
        folder_paths,
    );
    let model = parsed
        .get("options")
        .and_then(|o| o.get("model"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let created_at = parsed.get("createdAt").and_then(Value::as_i64).unwrap_or(0);
    let updated_at = parsed.get("updatedAt").and_then(Value::as_i64).unwrap_or(0);
    let mtime_ms = last_activity.unwrap_or(0).max(updated_at).max(created_at);
    let native_id = adopted_native_id
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or(orca_session_id);
    let mut title = parsed
        .get("conversationName")
        .and_then(Value::as_str)
        .and_then(normalize_title_text);
    let mut first_user_prompt: Option<String> = None;
    let has_tail = table_exists(&conn, "journal_text_tail");
    let mut all_messages = Vec::new();
    let mut preview = Session::default();

    if include_all_messages {
        let q = format!(
            "SELECT payload_json FROM journal_items WHERE {visible}
             ORDER BY sequence ASC, sequence_index ASC, ordinal ASC LIMIT ?"
        );
        let mut stmt = conn.prepare(&q).ok()?;
        let rows = stmt
            .query_map(
                params![
                    orca_session_id,
                    &epoch,
                    context_floor,
                    (OPENCODE_CAPTURE_RECORD_LIMIT + 1) as i64
                ],
                |r| r.get::<_, String>(0),
            )
            .ok()?;
        let mut captured = 0;
        for (index, row) in rows.enumerate() {
            // Node fails the whole read past either bound and never publishes a partial transcript.
            if index == OPENCODE_CAPTURE_RECORD_LIMIT {
                return None;
            }
            let raw = row.ok()?;
            if let Some(msg) = decode_stored_message(&conn, has_tail, orca_session_id, &epoch, &raw)
            {
                captured += msg.text.encode_utf16().count();
                if captured > OPENCODE_CAPTURE_TEXT_LIMIT {
                    return None;
                }
                if msg.role == "user" && title.is_none() {
                    title = normalize_title_text(&msg.text);
                }
                all_messages.push(msg);
            }
        }
    } else {
        if title.is_none() || full_first_user_prompt {
            let mut stmt = conn
                .prepare(
                    "SELECT payload_json FROM journal_items
                     WHERE session_id = ? AND epoch = ? AND hidden = 0 AND root = 1
                       AND kind = 'message' AND message_role = 'user' AND sequence > ?
                     ORDER BY sequence ASC, sequence_index ASC, ordinal ASC LIMIT 5",
                )
                .ok()?;
            let rows = stmt
                .query_map(params![orca_session_id, &epoch, context_floor], |r| {
                    r.get::<_, String>(0)
                })
                .ok()?;
            for raw in rows.filter_map(Result::ok) {
                if let Some(msg) =
                    decode_stored_message(&conn, has_tail, orca_session_id, &epoch, &raw)
                {
                    if !msg.text.trim().is_empty() {
                        if title.is_none() {
                            title = normalize_title_text(&msg.text);
                        }
                        if full_first_user_prompt {
                            first_user_prompt = extract_full_first_user_prompt_text(&msg.text);
                        }
                        break;
                    }
                }
            }
        }
        let q = format!(
            "SELECT payload_json FROM journal_items WHERE {visible}
             ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT ?"
        );
        let mut stmt = conn.prepare(&q).ok()?;
        let mut tail: Vec<JournalMessage> = stmt
            .query_map(
                params![orca_session_id, &epoch, context_floor, PREVIEW_TURNS as i64],
                |r| r.get::<_, String>(0),
            )
            .ok()?
            .filter_map(Result::ok)
            .filter_map(|raw| decode_stored_message(&conn, has_tail, orca_session_id, &epoch, &raw))
            .collect();
        if message_count > PREVIEW_TURNS {
            preview.mark_preview_truncated();
        }
        tail.reverse();
        for msg in tail {
            preview.preview(
                &msg.role,
                &json!(msg.text),
                msg.timestamp
                    .as_deref()
                    .and_then(|timestamp| chrono::DateTime::parse_from_rfc3339(timestamp).ok())
                    .map(|time| time.with_timezone(&chrono::Utc)),
            );
        }
    }

    let file = Transcript {
        path: PathBuf::from(format!(
            "{}#orca-journal:{}",
            db_path.display(),
            orca_session_id
        )),
        modified: UNIX_EPOCH + Duration::from_millis(mtime_ms.max(0) as u64),
        agent: provider,
        root: None,
        revision: None,
    };
    preview.id = native_id.to_owned();
    preview.title = title;
    preview.cwd = cwd;
    preview.model = model;
    preview.first = first_user_prompt;
    preview.count = if include_all_messages {
        all_messages.len()
    } else {
        message_count
    };
    preview
        .timeline(chrono::DateTime::from_timestamp_millis(created_at).filter(|_| created_at > 0));
    preview.timeline(chrono::DateTime::from_timestamp_millis(mtime_ms).filter(|_| mtime_ms > 0));
    let mut row = preview.finish_provider(
        &file,
        "local",
        provider,
        crate::provider_transcript::label(provider),
        String::new(),
        None,
    );
    row["resumeCommand"] = "".into();
    Some((row, all_messages))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn capture_fixture(rows: &[&str]) -> (std::path::PathBuf, Connection) {
        let path = std::env::temp_dir().join(format!("orca-capture-{}.db", uuid::Uuid::new_v4()));
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE agent_session_records(session_id TEXT, record_json TEXT, adopted_native_id TEXT);
             CREATE TABLE journal_chat_state(session_id TEXT PRIMARY KEY, epoch TEXT, last_sequence INTEGER, last_activity_at INTEGER);
             CREATE TABLE journal_items(session_id TEXT, epoch TEXT, hidden INTEGER, root INTEGER, kind TEXT, message_role TEXT, sequence INTEGER, sequence_index INTEGER, ordinal INTEGER, context_clear INTEGER, payload_json);",
        )
        .unwrap();
        let record = json!({"provider":"claude","location":{"executionHostId":"local"}});
        conn.execute(
            "INSERT INTO agent_session_records VALUES ('s', ?, NULL)",
            [record.to_string()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO journal_chat_state VALUES ('s', 'epoch', 2, 1)",
            [],
        )
        .unwrap();
        for (ordinal, payload) in rows.iter().enumerate() {
            conn.execute(
                "INSERT INTO journal_items VALUES ('s', 'epoch', 0, 1, 'message', 'user', ?, 0, ?, 0, ?)",
                params![ordinal as i64 + 1, ordinal as i64, payload.parse::<i64>().map_or_else(|_| payload.to_string().into(), rusqlite::types::Value::from)],
            )
            .unwrap();
        }
        (path, conn)
    }

    #[test]
    fn capture_fails_when_a_later_row_cannot_be_read() {
        let message = r#"{"itemId":"i1","revision":1,"observedAt":1,"body":{"kind":"message","role":"user","blocks":[{"type":"text","text":"hi"}]}}"#;
        let (ok_path, _ok) = capture_fixture(&[message, message]);
        let read = read_session(&ok_path, "s", false, true, None);
        std::fs::remove_file(&ok_path).unwrap();
        assert_eq!(read.map(|(_, messages)| messages.len()), Some(2));
        let (ok_path, _ok) = capture_fixture(&[message, message]);
        let (row, messages) = read_session_snapshot(&ok_path, "s", None).unwrap();
        std::fs::remove_file(&ok_path).unwrap();
        assert_eq!((row["messageCount"].as_u64(), messages.len()), (Some(2), 2));

        let (bad_path, _bad) = capture_fixture(&[message, "7"]);
        let read = read_session(&bad_path, "s", false, true, None);
        std::fs::remove_file(&bad_path).unwrap();
        assert!(read.is_none());
    }

    #[test]
    fn full_first_prompt_suppresses_instructions_and_bounds_by_utf16_units() {
        assert_eq!(
            extract_full_first_user_prompt_text("# AGENTS.md instructions\nrules"),
            None
        );
        assert_eq!(
            extract_full_first_user_prompt_text("\u{feff}<user_info>x</user_info>"),
            None
        );
        assert_eq!(
            extract_full_first_user_prompt_text("  first line\n\nsecond  ").as_deref(),
            Some("first line\n\nsecond")
        );
        let limit = FULL_FIRST_USER_PROMPT_SAFETY_LIMIT;
        let text = format!("{}😀", "a".repeat(limit - 1));
        let bounded = extract_full_first_user_prompt_text(&text).unwrap();
        assert_eq!(bounded.encode_utf16().count(), limit - 1);
    }

    #[test]
    fn tied_journal_rows_follow_session_id_order() {
        let path = std::env::temp_dir().join(format!("orca-order-{}.db", uuid::Uuid::new_v4()));
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE agent_session_records(session_id TEXT, record_json TEXT, adopted_native_id TEXT);
             CREATE TABLE journal_chat_state(session_id TEXT PRIMARY KEY, epoch TEXT, last_sequence INTEGER, last_activity_at INTEGER);
             CREATE TABLE journal_items(session_id TEXT, epoch TEXT, hidden INTEGER, root INTEGER, kind TEXT, message_role TEXT, sequence INTEGER, context_clear INTEGER);",
        )
        .unwrap();
        let record = json!({"provider":"claude","location":{"executionHostId":"local"}});
        for id in ["s01", "s00"] {
            conn.execute(
                "INSERT INTO agent_session_records VALUES (?, ?, NULL)",
                params![id, record.to_string()],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO journal_chat_state VALUES (?, 'epoch', 1, 1)",
                [id],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO journal_items VALUES (?, 'epoch', 0, 1, 'message', 'user', 1, 0)",
                [id],
            )
            .unwrap();
        }
        drop(conn);
        let rows = discover_rows(&path, |_, _| false);
        std::fs::remove_file(path).unwrap();
        let ids: Vec<_> = rows
            .as_ref()
            .unwrap()
            .iter()
            .map(|row| is_orca_journal_path(row.path.to_str().unwrap()).unwrap().1)
            .collect();
        assert_eq!(ids, ["s00", "s01"]);
    }
}
