use crate::claude_scan::{
    available, candidate_order, needs_node, provider_files, provider_roots, roots, text_task,
};
use crate::claude_text::{cut, token_boundary, trim};
use crate::claude_transcript::{indexed_messages, parse, Transcript};
use crate::{opencode2, provider_transcript};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::time::Duration;
use unicode_normalization::UnicodeNormalization;

pub type SearchResult<T> = Result<T, Box<dyn std::error::Error>>;
const SCHEMA: &str = include_str!("search-schema.sql");

pub struct ClaudeIndex {
    pub db: Connection,
    options: Value,
    last: Option<i64>,
    failed: usize,
    degraded: Vec<Value>,
    pub cutoff: Option<i64>,
    history_days: Option<i64>,
}

pub fn open(init: &Value) -> SearchResult<ClaudeIndex> {
    let options = init["roots"].clone();
    if !available(&options) {
        return Err("This operation requires the Node scanner.".into());
    }
    let path = init["databasePath"]
        .as_str()
        .ok_or("Missing search database path")?;
    if let Some(parent) = Path::new(path)
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
    {
        fs::create_dir_all(parent)?;
    }
    let db = Connection::open(path)?;
    db.busy_timeout(Duration::from_secs(5))?;
    let has_meta: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='meta')",
        [],
        |row| row.get(0),
    )?;
    if has_meta && meta(&db, "schema_version")? != "8" {
        return Err("Unsupported session index schema version.".into());
    }
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=FILE; PRAGMA cache_size=-2000;")?;
    db.execute_batch(SCHEMA)?;
    db.execute_batch("CREATE VIRTUAL TABLE IF NOT EXISTS temp.session_search_vocab USING fts5vocab(main,messages_fts,'instance');")?;
    db.execute(
        "INSERT OR IGNORE INTO meta VALUES ('schema_version','8')",
        [],
    )?;
    db.execute(
        "INSERT OR IGNORE INTO meta VALUES ('index_incarnation',?1)",
        [uuid::Uuid::new_v4().to_string()],
    )?;
    db.execute(
        "INSERT OR IGNORE INTO meta VALUES ('index_maintenance_generation','0')",
        [],
    )?;
    db.execute(
        "INSERT INTO messages_fts(messages_fts,rank) VALUES ('automerge',8)",
        [],
    )?;
    let history_days = history_days(&init["settings"]["historyDays"]);
    Ok(ClaudeIndex {
        db,
        options,
        last: None,
        failed: 0,
        degraded: Vec::new(),
        cutoff: history_cutoff(history_days, now_ms()),
        history_days,
    })
}

const HISTORY_DAYS_MAX: i64 = 3_650;

fn history_days(value: &Value) -> Option<i64> {
    let days = value
        .as_f64()
        .filter(|days| days.is_finite() && *days > 0.0)?
        .floor();
    (days >= 1.0).then(|| (days as i64).min(HISTORY_DAYS_MAX))
}

fn history_cutoff(days: Option<i64>, now_ms: i64) -> Option<i64> {
    days.map(|days| now_ms.saturating_sub(days.saturating_mul(86_400_000)))
}

fn now_ms() -> i64 {
    chrono::DateTime::<Utc>::from(std::time::SystemTime::now()).timestamp_millis()
}

pub fn meta(db: &Connection, key: &str) -> rusqlite::Result<String> {
    Ok(db
        .query_row("SELECT value FROM meta WHERE key=?1", [key], |r| r.get(0))
        .optional()?
        .unwrap_or_default())
}

pub fn generation(db: &Connection) -> rusqlite::Result<i64> {
    Ok(meta(db, "index_generation")?.parse().unwrap_or(0))
}

fn transcript_files(root: &Path) -> std::io::Result<Vec<(Transcript, Option<fs::Metadata>)>> {
    let mut files = Vec::new();
    let entries = match fs::read_dir(root) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(files),
        other => other?,
    };
    let mut collect = |entry: fs::DirEntry| -> std::io::Result<()> {
        let path = entry.path();
        if entry.file_type()?.is_file()
            && path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("jsonl"))
        {
            let stat = entry.metadata()?;
            files.push((Transcript::new(path, &stat)?, Some(stat)));
        }
        Ok(())
    };
    for entry in entries {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            for file in fs::read_dir(entry.path())? {
                collect(file?)?;
            }
        } else {
            collect(entry)?;
        }
    }
    Ok(files)
}

impl ClaudeIndex {
    pub fn update_roots(&mut self, options: Value) {
        if !options.is_null() {
            self.options = options;
        }
    }

    pub fn needs_node(&self) -> bool {
        needs_node(&self.options)
    }

    pub fn reconcile(&mut self) -> SearchResult<()> {
        let mut seen = HashSet::new();
        self.failed = 0;
        self.degraded.clear();
        let mut files = Vec::new();
        let mut configured_roots = roots(&self.options);
        for root in &configured_roots {
            match transcript_files(root) {
                Ok(found) => files.extend(found),
                Err(_) => self
                    .degraded
                    .push(json!({"root":root,"reason":"unreadable"})),
            }
        }
        let databases = opencode2::db_paths(&self.options);
        let (opencode_sessions, enumerated_databases) = opencode2::discover_enumerated(&databases);
        files.extend(opencode_sessions.into_iter().map(|file| (file, None)));
        for (agent, key, fallback) in provider_transcript::FILE_PROVIDERS {
            let mut options = self.options.clone();
            if agent == "antigravity" {
                options["includeAntigravityIdeSessions"] = Value::Bool(true);
                options["antigravityChatBrainDir"] = Value::Null;
            }
            for root in provider_roots(&options, agent, key, fallback)? {
                let mut discovered = provider_files(&root, agent, &|| false)?;
                if agent == "opencode" {
                    crate::opencode::without_database_copies(&mut discovered, &databases);
                }
                for file in discovered {
                    if let Ok(stat) = fs::metadata(&file.path) {
                        files.push((file, Some(stat)));
                    }
                }
                configured_roots.push(root);
            }
        }
        let journal_db = self.options["orcaJournalDbPath"].as_str().map(Path::new);
        let mut journal_listed = false;
        if let Some(db_path) = journal_db {
            let journal = crate::orca_journal::discover_rows(db_path, |agent, id| {
                files
                    .iter()
                    .any(|(file, _)| crate::orca_journal::native_covers(file, agent, id))
            });
            journal_listed = journal.is_some();
            files.extend(journal.into_iter().flatten().map(|file| (file, None)));
        }
        // Row ids follow this order and decide search candidate cutoffs and ties.
        let order = candidate_order(files.iter().map(|(file, _)| file));
        files.sort_by_cached_key(|(file, _)| order(file));
        // Recompute per pass so an expired transcript cannot be re-indexed after startup.
        let cutoff = history_cutoff(self.history_days, now_ms());
        for (file, stat) in files {
            if cutoff.is_some_and(|cutoff| file.modified_ms() < cutoff as f64) {
                continue;
            }
            let Some(path) = file.path.to_str() else {
                continue;
            };
            seen.insert(path.to_owned());
            let changed=!self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM files WHERE path=?1 AND size_bytes IS ?2 AND mtime_ms=?3 AND state='current' AND byte_offset>=0)",
                params![path,file_version(&file, stat.as_ref()),file.modified_ms()], |r|r.get::<_,bool>(0))?;
            if changed
                && write_file(
                    &mut self.db,
                    &file,
                    stat.as_ref(),
                    self.options.get("folderWorkspacePathsById"),
                )
                .is_err()
            {
                self.failed += 1;
            }
        }
        let paths: Vec<(String, f64)> = self
            .db
            .prepare("SELECT path, mtime_ms FROM files")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let unlisted: Vec<_> = self
            .degraded
            .iter()
            .map(|row| row["root"].clone())
            .collect();
        // Retire only proven absence: an unreadable source keeps its rows.
        for (path, mtime) in paths.iter().filter(|(path, _)| !seen.contains(path)) {
            let gone = if let Some((db, _)) = crate::orca_journal::is_orca_journal_path(path) {
                let db = Path::new(db);
                journal_db == Some(db) && (journal_listed || absent(db))
            } else if let Some((db, _)) = opencode2::reference(Path::new(path), None) {
                absent(db)
                    || databases.iter().any(|source| source == db)
                        && enumerated_databases.contains(db)
            } else if let Some(root) = configured_roots
                .iter()
                .filter(|root| Path::new(path).starts_with(root))
                .max_by_key(|root| root.as_os_str().len())
            {
                if unlisted.contains(&json!(root)) {
                    false
                } else {
                    match listed_in(Path::new(path), root) {
                        None => {
                            let row = json!({"root":root,"reason":"unreadable"});
                            if !self.degraded.contains(&row) {
                                self.degraded.push(row);
                            }
                            false
                        }
                        Some(false) => true,
                        // A listed file stays indexed unless its stored mtime fell out of retention.
                        Some(true) => cutoff.is_some_and(|cutoff| *mtime < cutoff as f64),
                    }
                }
            } else {
                false
            };
            if gone {
                let tx = self.db.transaction()?;
                remove_file(&tx, path)?;
                tx.commit()?;
            }
        }
        self.last =
            Some(chrono::DateTime::<Utc>::from(std::time::SystemTime::now()).timestamp_millis());
        self.db.execute_batch("PRAGMA shrink_memory;")?;
        Ok(())
    }

    pub fn status(&self) -> SearchResult<Value> {
        let files: i64 = self.db.query_row(
            "SELECT count(*) FROM files WHERE state='current'",
            [],
            |r| r.get(0),
        )?;
        let messages:i64=self.db.query_row("SELECT count(*) FROM messages WHERE role!='tool' AND session_row_id IN (SELECT id FROM sessions)",[],|r|r.get(0))?;
        let mut agents = serde_json::Map::new();
        for row in self
            .db
            .prepare("SELECT agent,count(*) FROM sessions GROUP BY agent")?
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
        {
            let (agent, count) = row?;
            agents.insert(agent, json!(count));
        }
        let phase = if self.failed > 0 || !self.degraded.is_empty() {
            "degraded"
        } else if self.last.is_some() {
            "current"
        } else {
            "indexing"
        };
        Ok(
            json!({"enabled":true,"phase":phase,"filesIndexed":files,"filesDue":0,"filesFailed":self.failed,"messagesIndexed":messages,"sessionsByAgent":agents,"generation":generation(&self.db)?,"degradedRoots":self.degraded,"lastSweepCompletedAt":self.last,"lastReconcileAt":self.last}),
        )
    }

    pub fn clear(&mut self) -> SearchResult<()> {
        let tx = self.db.transaction()?;
        tx.execute_batch("DELETE FROM messages_fts; DELETE FROM messages; DELETE FROM files; DELETE FROM sessions; DELETE FROM sqlite_sequence WHERE name='sessions'; DELETE FROM meta WHERE key IN ('index_generation','index_maintenance_generation');")?;
        tx.execute(
            "UPDATE meta SET value=?1 WHERE key='index_incarnation'",
            [uuid::Uuid::new_v4().to_string()],
        )?;
        tx.commit()?;
        self.reconcile()
    }
}

/// Whether the folder walk up to `root` names `path`; `None` when no listing can answer.
fn listed_in(path: &Path, root: &Path) -> Option<bool> {
    let (mut dir, mut child) = (path.parent()?, path.file_name()?);
    while dir.starts_with(root) {
        match fs::read_dir(dir) {
            Ok(entries) => {
                for entry in entries {
                    if entry.ok()?.file_name() == child {
                        return Some(true);
                    }
                }
                return Some(false);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                child = dir.file_name()?;
                dir = dir.parent()?;
            }
            Err(_) => return None,
        }
    }
    None
}

fn absent(container: &Path) -> bool {
    container
        .parent()
        .is_some_and(|root| listed_in(container, root) == Some(false))
}

fn remove_file(tx: &Transaction<'_>, path: &str) -> rusqlite::Result<()> {
    let id = tx
        .query_row(
            "SELECT session_row_id FROM files WHERE path=?1",
            [path],
            |r| r.get::<_, Option<i64>>(0),
        )
        .optional()?
        .flatten();
    tx.execute("DELETE FROM files WHERE path=?1", [path])?;
    if let Some(id) = id {
        tx.execute("DELETE FROM messages_fts WHERE rowid IN (SELECT id FROM messages WHERE session_row_id=?1)",[id])?;
        tx.execute("DELETE FROM messages WHERE session_row_id=?1", [id])?;
        tx.execute("DELETE FROM sessions WHERE id=?1", [id])?;
    }
    Ok(())
}

fn write_file(
    db: &mut Connection,
    file: &Transcript,
    stat: Option<&fs::Metadata>,
    folder_paths: Option<&Value>,
) -> SearchResult<()> {
    let row = if let Some((db, sid)) =
        crate::orca_journal::is_orca_journal_path(&file.path.to_string_lossy())
    {
        crate::orca_journal::read_session(Path::new(db), sid, false, false, folder_paths)
            .map(|(r, _)| r)
            .ok_or("Missing journal session")?
    } else {
        match file.agent {
            "claude" => parse(file, "local", false, true)?.0,
            "opencode2" => opencode2::parse(&file.path, None, "local", false)?,
            agent => provider_transcript::parse_provider(agent, file, "local", false)?.0,
        }
    };
    let path = file.path.to_str().ok_or("Invalid transcript path")?;
    let byte_offset = match (file.revision, stat) {
        (Some(revision), _) => Some(revision),
        (None, Some(stat)) if newline_resumable(file.agent, &file.path) => {
            Some(consumed_through(&file.path, stat.len())? as i64)
        }
        (None, Some(stat)) => Some(stat.len() as i64),
        (None, None) => None,
    };
    let version = file_version(file, stat);
    let tx = db.transaction()?;
    remove_file(&tx, path)?;
    let insert_file = |id: Option<i64>| {
        tx.execute("INSERT INTO files(path,dev,ino,byte_offset,mtime_ms,size_bytes,session_row_id) VALUES(?1,?2,?3,coalesce(?4,0),?5,?6,?7)",
        params![path,stat.map(|stat|stat.dev() as i64),stat.map(|stat|stat.ino() as i64),byte_offset,file.modified_ms(),version,id])
    };
    if text_task(&row) || row["sessionId"].as_str().is_none_or(str::is_empty) {
        if let Some(stat) = stat {
            check_stat(file, stat)?;
        }
        insert_file(None)?;
        tx.commit()?;
        return Ok(());
    }
    tx.execute("INSERT INTO sessions(agent,session_id,file_path,title,cwd,cwd_key,branch,created_at,updated_at,message_count,resume_command,codex_home) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
      params![row["agent"].as_str(),row["sessionId"].as_str(),row["filePath"].as_str(),row["title"].as_str(),row["cwd"].as_str(),row["cwd"].as_str().map(|s|s.nfc().collect::<String>()),row["branch"].as_str(),row["createdAt"].as_str(),row["updatedAt"].as_str(),row["messageCount"].as_i64(),row["resumeCommand"].as_str(),row["codexHome"].as_str()])?;
    let id = tx.last_insert_rowid();
    insert_file(Some(id))?;
    let mut digest = String::new();
    let mut count = 0;
    let mut slice = Slices::default();
    let mut failure = None;
    let mut emit = |role: &str, text: &str, stamp: Option<&str>| {
        if failure.is_some() {
            return false;
        }
        let bounded = cut(text, 256 * 1024);
        if trim(bounded).is_empty() {
            return true;
        }
        if count < 8 {
            let mut sha = Sha256::new();
            for s in [&*digest, "\0", role, "\0", bounded] {
                sha.update(s.as_bytes());
            }
            digest = sha
                .finalize()
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect();
            count += 1;
        }
        if role == "tool" {
            return true;
        }
        if let Err(error) = write_message(
            &tx,
            id,
            role,
            bounded,
            stamp,
            bounded.len() < text.len(),
            &mut slice,
        ) {
            failure = Some(error);
            return false;
        }
        true
    };
    if let Some((db, sid)) = crate::orca_journal::is_orca_journal_path(&file.path.to_string_lossy())
    {
        // A capture over its limits must fail the write, so the transaction rolls back and the file stays due.
        let (_, msgs) =
            crate::orca_journal::read_session(Path::new(db), sid, false, true, folder_paths)
                .ok_or("Orca journal capture exceeded its limits")?;
        for m in msgs {
            emit(&m.role, &m.text, m.timestamp.as_deref());
        }
    } else {
        match file.agent {
            "claude" => indexed_messages(file, &mut emit)?,
            "opencode2" => opencode2::capture(&file.path, &mut emit)?,
            agent => {
                provider_transcript::parse_with_sink(agent, file, "local", false, Some(&mut emit))?;
            }
        }
    }
    if let Some(error) = failure {
        return Err(error.into());
    }
    if let Some(stat) = stat {
        check_stat(file, stat)?;
    }
    tx.execute(
        "UPDATE sessions SET content_hash=?1,content_hash_count=?2 WHERE id=?3",
        params![(!digest.is_empty()).then_some(digest), count, id],
    )?;
    // Node commits large transcripts in slices, and each one advances the index generation.
    for _ in 0..=slice.full {
        tx.execute(
            "UPDATE files SET byte_offset=byte_offset WHERE path=?1",
            [path],
        )?;
    }
    tx.commit()?;
    Ok(())
}

fn file_version(file: &Transcript, stat: Option<&fs::Metadata>) -> Option<i64> {
    stat.map(|stat| stat.len() as i64).or(file.revision)
}

// Node resumes these JSONL-backed transcripts only through newline-terminated records.
fn newline_resumable(agent: &str, path: &Path) -> bool {
    match agent {
        "claude" | "codex" | "codebuddy" | "qoder" | "copilot" | "droid" | "pi" | "omp"
        | "prime-agent" | "openclaw" => true,
        "gemini" => path.extension().is_some_and(|ext| ext == "jsonl"),
        _ => false,
    }
}

// Node commits only newline-terminated JSONL records; an unterminated tail stays unread.
fn consumed_through(path: &Path, size: u64) -> std::io::Result<u64> {
    let mut file = fs::File::open(path)?;
    let mut end = size;
    let mut buf = [0u8; 8192];
    while end > 0 {
        let start = end.saturating_sub(buf.len() as u64);
        let len = (end - start) as usize;
        file.seek(SeekFrom::Start(start))?;
        file.read_exact(&mut buf[..len])?;
        if let Some(at) = buf[..len].iter().rposition(|&b| b == b'\n') {
            return Ok(start + at as u64 + 1);
        }
        end = start;
    }
    Ok(0)
}

fn check_stat(file: &Transcript, expected: &fs::Metadata) -> SearchResult<()> {
    let current = fs::metadata(&file.path)?;
    if (
        current.dev(),
        current.ino(),
        current.len(),
        current.modified()?,
    ) != (
        expected.dev(),
        expected.ino(),
        expected.len(),
        expected.modified()?,
    ) {
        return Err("Transcript changed while indexing.".into());
    }
    Ok(())
}

#[derive(Default)]
struct Slices {
    units: usize,
    full: usize,
}

fn write_message(
    tx: &Transaction<'_>,
    id: i64,
    role: &str,
    mut text: &str,
    stamp: Option<&str>,
    truncated: bool,
    slice: &mut Slices,
) -> rusqlite::Result<()> {
    let mut meta = tx.prepare_cached(
        "INSERT INTO messages(session_row_id,role,ts,text_truncated) VALUES (?1,?2,?3,?4)",
    )?;
    let mut fts=tx.prepare_cached("INSERT INTO messages_fts(rowid,user_text,assistant_text,tool_text,identifiers) VALUES(?1,?2,?3,'',?4)")?;
    while !text.is_empty() {
        let mut chunk = cut(text, 8000);
        if chunk.len() < text.len() {
            let floor = cut(chunk, 4000).len();
            if let Some((offset, c)) = chunk
                .char_indices()
                .rev()
                .find(|(i, c)| *i >= floor && token_boundary(*c))
            {
                chunk = &chunk[..offset + c.len_utf8()];
            }
        }
        meta.execute(params![id, role, stamp, truncated])?;
        let row = tx.last_insert_rowid();
        fts.execute(params![
            row,
            if role == "user" { chunk } else { "" },
            if role == "assistant" { chunk } else { "" },
            crate::search_query::identifier_terms(chunk, 4000).join(" ")
        ])?;
        text = &text[chunk.len()..];
        slice.units += chunk.encode_utf16().count();
        if slice.units >= 256 * 1024 {
            slice.units = 0;
            slice.full += 1;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn history_days_match_node_normalization() {
        assert_eq!(history_days(&json!(null)), None);
        assert_eq!(history_days(&json!(0)), None);
        assert_eq!(history_days(&json!(-3)), None);
        assert_eq!(history_days(&json!(0.5)), None);
        assert_eq!(history_days(&json!(7.9)), Some(7));
        assert_eq!(history_days(&json!(10_000)), Some(HISTORY_DAYS_MAX));
        assert_eq!(history_cutoff(Some(1), 86_400_000), Some(0));
        assert_eq!(history_cutoff(None, 86_400_000), None);
    }

    #[test]
    fn retires_only_proven_absence() -> SearchResult<()> {
        let home = std::env::temp_dir().join(format!("orca-prune-{}", uuid::Uuid::new_v4()));
        let codex = home.join("codex");
        fs::create_dir_all(codex.join("locked"))?;
        let record = "{\"type\":\"session_meta\",\"payload\":{\"id\":\"ID\",\"cwd\":\"/w\"}}\n";
        for (path, id) in [("locked/rollout-a.jsonl", "a"), ("rollout-b.jsonl", "b")] {
            fs::write(codex.join(path), record.replace("ID", id))?;
        }
        let database = home.join("opencode.db");
        let source = Connection::open(&database)?;
        source.execute_batch("CREATE TABLE session_v2(id TEXT,time_created INTEGER,time_updated INTEGER); CREATE TABLE session_message(id TEXT,session_id TEXT,type TEXT,data TEXT,time_created INTEGER,seq INTEGER); INSERT INTO session_v2 VALUES('s',1,2);")?;
        let journal = home.join("journal.db");
        let chats = Connection::open(&journal)?;
        chats.execute_batch("CREATE TABLE agent_session_records(session_id TEXT,record_json TEXT,adopted_native_id TEXT); CREATE TABLE journal_chat_state(session_id TEXT,epoch TEXT,last_sequence INTEGER,last_activity_at INTEGER); CREATE TABLE journal_items(session_id TEXT,epoch TEXT,sequence INTEGER,hidden INTEGER,root INTEGER,kind TEXT,message_role TEXT,context_clear INTEGER);")?;
        let mut options = json!({"claudeProjectsDir":home.join("none"),"opencodeDbPaths":[database],"orcaJournalDbPath":journal});
        for (_, key, _) in provider_transcript::FILE_PROVIDERS {
            options[key] = json!(home.join(key));
        }
        options["codexSessionsDir"] = json!(codex);
        let mut index = open(&json!({"databasePath":home.join("index.db"),"roots":options}))?;
        index.reconcile()?;
        let forgotten = format!("{}#orca-journal:gone", journal.display());
        index.db.execute(
            "INSERT INTO files(path,byte_offset,mtime_ms) VALUES(?1,0,0)",
            [&forgotten],
        )?;
        let has = |index: &ClaudeIndex, suffix: &str| -> rusqlite::Result<bool> {
            index.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM files WHERE path LIKE '%'||?1)",
                [suffix],
                |r| r.get(0),
            )
        };
        let locked = codex.join("locked");
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000))?;
        fs::remove_file(codex.join("rollout-b.jsonl"))?;
        source.execute_batch("DROP TABLE session_v2")?;
        index.reconcile()?;
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755))?;
        assert!(has(&index, "rollout-a.jsonl")?);
        assert!(has(&index, "opencode.db#s")?);
        assert!(!has(&index, "rollout-b.jsonl")?);
        assert!(!has(&index, "#orca-journal:gone")?);
        fs::remove_dir_all(home)?;
        Ok(())
    }
}
