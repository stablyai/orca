use crate::claude_text::{field, normalized};
use crate::claude_transcript::date;
use crate::opencode2::{columns, db_open};
use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{hash_map::Entry, HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::SystemTime;

const MAX_BYTES: u64 = 4 * 1024 * 1024;
const MAX_ENTRIES: usize = 10_000;

type Observations = HashMap<String, Option<String>>;
type Fingerprint = Vec<Option<(SystemTime, u64)>>;
type Roots = HashMap<PathBuf, (Fingerprint, WorkspaceIndex)>;
static ROOTS: LazyLock<Mutex<Roots>> = LazyLock::new(Mutex::default);

#[derive(Default)]
struct WorkspaceIndex {
    paths: Observations,
    uris: Observations,
    prompts: HashMap<String, Vec<(i64, String)>>,
    titles: HashMap<String, String>,
    summary: Option<(Connection, bool)>,
}

fn read(path: &Path) -> Option<Vec<u8>> {
    let file = File::open(path).ok()?;
    let stat = file.metadata().ok()?;
    if !stat.is_file() || stat.len() > MAX_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= MAX_BYTES).then_some(bytes)
}

fn json_file(path: &Path) -> Value {
    read(path)
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn entries(value: &Value) -> impl Iterator<Item = (&String, &Value)> {
    value.as_object().into_iter().flatten().take(MAX_ENTRIES)
}

fn observe(map: &mut Observations, id: &str, path: Option<String>) {
    if id.is_empty()
        || id.encode_utf16().count() > 512
        || path
            .as_deref()
            .is_some_and(|path| path.is_empty() || path.encode_utf16().count() > 4096)
    {
        return;
    }
    match map.entry(id.to_owned()) {
        Entry::Vacant(entry) => {
            entry.insert(path);
        }
        Entry::Occupied(mut entry) if entry.get() != &path => {
            entry.insert(None);
        }
        Entry::Occupied(_) => {}
    }
}

fn absolute(path: &str) -> bool {
    path.starts_with(['/', '\\'])
        || matches!(path.as_bytes(), [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic())
}

fn workspace_uri(value: &Value) -> Option<String> {
    let [uri] = value.as_array()?.as_slice() else {
        return None;
    };
    let uri = uri.as_str()?.trim();
    let (scheme, rest) = uri.split_once(':')?;
    if !scheme.eq_ignore_ascii_case("file") {
        return None;
    }
    let rest = rest.split(['?', '#']).next()?.replace('\\', "/");
    let (host, path) = if let Some(rest) = rest.strip_prefix("//") {
        rest.split_once('/')
            .map(|(host, path)| (host, format!("/{path}")))?
    } else {
        ("", rest)
    };
    let host = if host.eq_ignore_ascii_case("localhost") {
        ""
    } else {
        host
    };
    let mut decoded = Vec::new();
    let mut bytes = path.bytes();
    while let Some(byte) = bytes.next() {
        if byte == b'%' {
            let hi = (bytes.next()? as char).to_digit(16)?;
            let lo = (bytes.next()? as char).to_digit(16)?;
            let byte = (hi * 16 + lo) as u8;
            if byte == b'/' {
                return None;
            }
            decoded.push(byte);
        } else {
            decoded.push(byte);
        }
    }
    let path = String::from_utf8(decoded).ok()?;
    let drive = matches!(path.as_bytes(), [b'/', drive, b':', b'/', ..] | [b'/', drive, b':'] if drive.is_ascii_alphabetic());
    if !host.is_empty() {
        return Some(format!(
            "\\\\{}{}",
            host.to_ascii_lowercase(),
            path.replace('/', "\\")
        ));
    }
    if drive {
        return Some(path[1..].replace('/', "\\"));
    }
    path.starts_with('/').then_some(path)
}

fn timestamp(value: &Value) -> Option<i64> {
    if let Some(number) = value.as_f64().filter(|number| *number > 0.0) {
        return Some(if number > 1e12 {
            number as i64
        } else {
            (number * 1000.0) as i64
        });
    }
    date(value).map(|stamp| stamp.timestamp_millis())
}

impl WorkspaceIndex {
    fn read(paths: &[PathBuf]) -> Self {
        let mut index = Self::default();
        if let Some(history) = read(&paths[0]) {
            for line in history.split(|ch| *ch == b'\n').take(MAX_ENTRIES) {
                let Ok(record) = serde_json::from_slice::<Value>(line) else {
                    continue;
                };
                let (Some(cwd), Some(at)) = (
                    field(&record["workspace"]).filter(|cwd| cwd.encode_utf16().count() <= 4096),
                    timestamp(&record["timestamp"]),
                ) else {
                    continue;
                };
                if let Some(id) = record["conversationId"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                {
                    match index.paths.entry(id.to_owned()) {
                        Entry::Vacant(entry) => {
                            entry.insert(Some(cwd.to_owned()));
                        }
                        Entry::Occupied(mut entry) if entry.get().as_deref() != Some(cwd) => {
                            entry.insert(None);
                        }
                        Entry::Occupied(_) => {}
                    }
                } else if let Some(prompt) = record["display"]
                    .as_str()
                    .filter(|prompt| prompt.encode_utf16().count() <= 4096)
                    .and_then(|prompt| normalized([prompt], 96))
                    .filter(|prompt| !prompt.ends_with("..."))
                {
                    index
                        .prompts
                        .entry(
                            Sha256::digest(prompt)
                                .iter()
                                .map(|byte| format!("{byte:02x}"))
                                .collect(),
                        )
                        .or_default()
                        .push((at, cwd.to_owned()));
                }
            }
        }
        let mut projects = Observations::new();
        for (key, value) in entries(&json_file(&paths[2])) {
            if let Some(value) = value.as_str() {
                if absolute(key) {
                    observe(&mut projects, value, Some(key.clone()));
                } else if absolute(value) {
                    observe(&mut projects, key, Some(value.to_owned()));
                }
            }
        }
        let mut metadata_paths = Observations::new();
        for (path, id) in entries(&json_file(&paths[3])) {
            if let Some(id) = id.as_str().filter(|_| absolute(path)) {
                observe(&mut metadata_paths, id, Some(path.clone()));
            }
        }
        for (id, row) in entries(&json_file(&paths[1])["conversations"]) {
            let summary = &row["summary"];
            if let Some(path) = summary["ProjectID"]
                .as_str()
                .and_then(|id| projects.get(id))
            {
                observe(&mut metadata_paths, id, path.clone());
            }
            if let Some(path) = workspace_uri(&summary["WorkspaceURIs"]) {
                observe(&mut index.uris, id, Some(path));
            }
            if id.encode_utf16().count() <= 512 {
                if let Some(title) = summary["Title"]
                    .as_str()
                    .and_then(|text| normalized([text], 96))
                {
                    index.titles.insert(id.clone(), title);
                }
            }
        }
        for (id, path) in metadata_paths {
            observe(&mut index.paths, &id, path);
        }
        index.summary = db_open(&paths[4]).ok().and_then(|db| {
            let columns = columns(&db, "conversation_summaries").ok()?;
            (columns.contains("conversation_id") && columns.contains("workspace_uris"))
                .then_some((db, columns.contains("parent_conversation_id")))
        });
        index
    }

    fn resolve(&self, id: &str, opening: Option<(&str, i64)>) -> Option<String> {
        if let Some(path) = self.paths.get(id) {
            return path.clone();
        }
        let prompt_match = opening.and_then(|(hash, at)| {
            let mut matches = self
                .prompts
                .get(hash)?
                .iter()
                .filter(|(stamp, _)| stamp.abs_diff(at) <= 2000);
            let (_, path) = matches.next()?;
            matches.next().is_none().then(|| path.clone())
        });
        if let Some(path) = self.uris.get(id) {
            return prompt_match.or_else(|| path.clone());
        }
        prompt_match.or_else(|| self.summary_path(id))
    }

    fn summary_path(&self, id: &str) -> Option<String> {
        let (db, has_parent) = self.summary.as_ref()?;
        let mut id = id.to_owned();
        let mut seen = HashSet::new();
        let parent = if *has_parent {
            "CASE WHEN typeof(parent_conversation_id)='text' AND octet_length(parent_conversation_id)<=512 THEN parent_conversation_id END"
        } else {
            "NULL"
        };
        let query = format!(
            "SELECT CASE WHEN typeof(workspace_uris)='text' AND octet_length(workspace_uris)<=16384 THEN workspace_uris END, typeof(workspace_uris), {parent} FROM conversation_summaries WHERE conversation_id=?1"
        );
        let mut statement = db.prepare_cached(&query).ok()?;
        for _ in 0..=32 {
            if id.encode_utf16().count() > 512 || !seen.insert(id.clone()) {
                return None;
            }
            let (raw, kind, parent): (Option<String>, String, Option<String>) = statement
                .query_row([&id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                .optional()
                .ok()??;
            match raw.as_deref().map(str::trim) {
                Some(raw) if !raw.is_empty() => {
                    let value = serde_json::from_str::<Value>(raw).ok()?;
                    if !value.as_array().is_some_and(Vec::is_empty) {
                        return workspace_uri(&value)
                            .filter(|path| path.encode_utf16().count() <= 4096);
                    }
                }
                None if kind != "null" => return None,
                _ => {}
            }
            id = parent?.trim().to_owned();
            if id.is_empty() {
                return None;
            }
        }
        None
    }
}

fn with_index<T>(root: &Path, resolve: impl FnOnce(&WorkspaceIndex) -> T) -> Option<T> {
    let paths = [
        root.join("history.jsonl"),
        root.join("cache/conversation_metadata.json"),
        root.join("cache/projects.json"),
        root.join("cache/last_conversations.json"),
        root.join("conversation_summaries.db"),
    ];
    let fingerprint = paths
        .iter()
        .map(|path| {
            let stat = fs::metadata(path).ok()?;
            Some((stat.modified().ok()?, stat.len()))
        })
        .collect::<Vec<_>>();
    let mut roots = ROOTS.lock().ok()?;
    if let Some((prior, index)) = roots.get(root) {
        if *prior == fingerprint {
            return Some(resolve(index));
        }
    }
    if roots.len() >= 4 {
        roots.clear();
    }
    let index = WorkspaceIndex::read(&paths);
    let result = resolve(&index);
    roots.insert(root.to_owned(), (fingerprint, index));
    Some(result)
}

pub fn resolve(root: &Path, id: &str, opening: Option<&Value>) -> Option<String> {
    if root.ends_with("antigravity-acp")
        && id.len() <= 512
        && Path::new(id).file_name().and_then(|name| name.to_str()) == Some(id)
    {
        let meta = json_file(&root.join("conversations").join(format!("{id}.meta")));
        if let Some(cwd) = field(&meta["cwd"]).filter(|cwd| cwd.encode_utf16().count() <= 4096) {
            return Some(cwd.to_owned());
        }
        return with_index(root, |index| index.summary_path(id)).flatten();
    }
    let opening =
        opening.and_then(|row| Some((row["hash"].as_str()?, timestamp(&row["timestamp"])?)));
    with_index(root, |index| index.resolve(id, opening)).flatten()
}

pub fn title(root: &Path, id: &str) -> Option<String> {
    with_index(root, |index| index.titles.get(id).cloned()).flatten()
}
