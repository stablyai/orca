use crate::claude_text::{between, field, normalized, parts, title_part, trim};
use crate::claude_transcript::{children, iso, parse, records, sort_time, Transcript};
use crate::ipc::CANCELLED;
use crate::opencode2;
use crate::parse_cache::ParseCache;
use crate::provider_transcript::{self, FILE_PROVIDERS};
use serde_json::{json, Value};
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, DirEntry};
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use unicode_normalization::UnicodeNormalization;

pub const UNSUPPORTED: &str = "This operation requires the Node scanner.";
const CACHE_LIMIT: usize = 4096;
const ISSUE_LIMIT: usize = 500;
const PARSE_BATCH_SIZE: usize = 16;
type ParsedTranscript = (Value, usize, bool);

/// Node recounts late subagent transcripts for zero-message Claude parents on every cache hit.
fn refreshed_subagent_count(file: &Transcript, mut row: Value) -> Value {
    let is_journal =
        crate::orca_journal::is_orca_journal_path(&file.path.to_string_lossy()).is_some();
    if file.agent == "claude" && !is_journal && row["messageCount"].as_u64() == Some(0) {
        row["subagentTranscriptCount"] = children(file).count().into();
    }
    row
}

#[derive(Default)]
pub struct ClaudeScanner {
    titles: VecDeque<(String, Value)>,
    parsed: VecDeque<(PathBuf, SystemTime, u64, Value, bool)>,
    scope_cwds: HashMap<PathBuf, String>,
    persistent: Option<ParseCache>,
}

pub fn available(options: &Value) -> bool {
    let Some(fields) = options.as_object() else {
        return false;
    };
    fields.iter().all(|(key, value)| match key.as_str() {
        "claudeProjectsDir" => value.is_null() || local_path(value).is_some(),
        "claudeProfileProjectsDirs" => value
            .as_array()
            .is_none_or(|paths| paths.iter().all(|path| local_path(path).is_some())),
        "wslHomeDirs" => value.as_array().is_none_or(Vec::is_empty),
        "wslOpenCodeReaders" | "devinAccountCliDirs" => value.as_array().is_some_and(Vec::is_empty),
        "platform" => value
            .as_str()
            .is_none_or(|platform| matches!(platform, "linux" | "darwin")),
        "limit"
        | "limitPerAgent"
        | "unlimited"
        | "scopePaths"
        | "scopeOnly"
        | "executionHostId"
        | "additionalCodexSessionsDirs"
        | "antigravityAppHome"
        | "antigravityChatBrainDir"
        | "includeAntigravityIdeSessions"
        | "opencodeDbPaths"
        | "opencodeStorageDir"
        | "opencodeAccountDataDirs"
        | "defaultCodexHomeDir"
        | "orcaJournalDbPath"
        | "folderWorkspacePathsById" => true,
        _ => FILE_PROVIDERS.iter().any(|(_, root, _)| key == root),
    })
}

pub fn needs_node(options: &Value) -> bool {
    !available(options)
        || crate::opencode::has_v1_sessions(&opencode2::db_paths(options))
        || devin_cli_dir(
            std::env::var_os("DEVIN_HOME"),
            std::env::var_os("XDG_DATA_HOME"),
            std::env::var_os("HOME"),
        )
        .is_some_and(|dir| dir.join("sessions.db").is_file())
}

/// Mirrors Node's `defaultDevinCliDirectory`: the Devin CLI database lives here, and only Node reads it.
fn devin_cli_dir(
    devin_home: Option<std::ffi::OsString>,
    xdg_data_home: Option<std::ffi::OsString>,
    home: Option<std::ffi::OsString>,
) -> Option<PathBuf> {
    let absolute =
        |value: std::ffi::OsString| Some(PathBuf::from(value)).filter(|p| p.is_absolute());
    if let Some(dir) = devin_home.and_then(absolute) {
        return Some(dir);
    }
    let data = xdg_data_home.and_then(absolute).or_else(|| {
        home.and_then(absolute)
            .map(|home| home.join(".local/share"))
    })?;
    Some(data.join("devin").join("cli"))
}

fn local_path(value: &Value) -> Option<&Path> {
    field(value)
        .filter(|path| {
            let drive = path.as_bytes().get(..3).is_some_and(|head| {
                head[0].is_ascii_alphabetic() && head[1] == b':' && matches!(head[2], b'/' | b'\\')
            });
            !drive
                && !path.starts_with("\\\\")
                && !path
                    .get(..5)
                    .is_some_and(|head| head.eq_ignore_ascii_case("//wsl"))
                && !path.contains("#orca-journal:")
        })
        .map(Path::new)
}

pub fn roots(options: &Value) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(path) = local_path(&options["claudeProjectsDir"]) {
        roots.push(path.to_owned());
    } else {
        if let Some(path) = std::env::var_os("CLAUDE_CONFIG_DIR")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
        {
            roots.push(path.join("projects"));
        }
        if let Some(home) = std::env::var_os("HOME") {
            roots.push(PathBuf::from(home).join(".claude/projects"));
        }
    }
    roots.extend(
        options["claudeProfileProjectsDirs"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(local_path)
            .map(Path::to_owned),
    );
    let mut seen = HashSet::new();
    roots.retain(|path| seen.insert(path.canonicalize().unwrap_or_else(|_| path.clone())));
    roots
}

fn entries(path: &Path) -> impl Iterator<Item = DirEntry> {
    fs::read_dir(path).into_iter().flatten().flatten()
}

fn transcript(
    entry: DirEntry,
    host: &str,
    issues: &mut Vec<Value>,
) -> Option<(Transcript, (u64, u64))> {
    if !entry.file_type().ok()?.is_file()
        || !entry.path().extension()?.eq_ignore_ascii_case("jsonl")
    {
        return None;
    }
    let path = entry.path();
    match entry.metadata().and_then(|stat| {
        Transcript::new(path.clone(), &stat).map(|file| (file, (stat.dev(), stat.ino())))
    }) {
        Ok(file) => Some(file),
        Err(error) => {
            remember_issue(
                issues,
                json!({"agent":"claude","executionHostId":host,"path":path,"message":file_error(error,&path,"stat")}),
            );
            None
        }
    }
}

struct ClaudeBucket {
    scoped_path: Option<PathBuf>,
    files: Vec<Transcript>,
}

struct ClaudeRoot {
    buckets: Vec<ClaudeBucket>,
    identities: HashSet<(u64, u64)>,
    issues: Vec<Value>,
}

fn discover_claude_root(
    root: &Path,
    host: &str,
    prefixes: &HashSet<String>,
    only: bool,
    cancelled: &impl Fn() -> bool,
) -> Result<ClaudeRoot, &'static str> {
    let mut buckets = Vec::new();
    let mut identities = HashSet::new();
    let mut issues = Vec::new();
    for entry in entries(root) {
        if cancelled() {
            return Err(CANCELLED);
        }
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            let path = entry.path();
            let in_bucket = bucket_in_scope(&path, prefixes);
            if only && !in_bucket {
                continue;
            }
            let files = entries(&path)
                .filter_map(|entry| transcript(entry, host, &mut issues))
                .map(|(file, id)| {
                    identities.insert(id);
                    file
                })
                .collect();
            buckets.push(ClaudeBucket {
                scoped_path: in_bucket.then_some(path),
                files,
            });
        } else if !only {
            if let Some((file, id)) = transcript(entry, host, &mut issues) {
                identities.insert(id);
                buckets.push(ClaudeBucket {
                    scoped_path: None,
                    files: vec![file],
                });
            }
        }
    }
    Ok(ClaudeRoot {
        buckets,
        identities,
        issues,
    })
}

fn newest(files: &mut [Transcript]) {
    files.sort_by_key(|file| (Reverse(file.modified), provider_order(file.agent)));
}

pub fn provider_order(agent: &str) -> usize {
    [
        "claude",
        "codex",
        "pi",
        "omp",
        "gemini",
        "antigravity",
        "opencode",
        "opencode2",
    ]
    .iter()
    .position(|name| *name == agent)
    .unwrap_or(usize::MAX)
}

fn antigravity_alias(file: &Transcript) -> Option<(&Path, bool)> {
    (file.agent == "antigravity")
        .then(|| provider_transcript::antigravity_layout(&file.path))
        .flatten()
        .map(|(conversation, _)| {
            let full = file.path.ends_with("transcript_full.jsonl")
                || file
                    .path
                    .parent()
                    .is_some_and(|parent| parent.ends_with("transcript_full"));
            (conversation, full)
        })
}

fn antigravity_candidate_times<'a>(
    files: impl Iterator<Item = &'a Transcript>,
) -> HashMap<PathBuf, SystemTime> {
    let mut times = HashMap::new();
    for file in files {
        if let Some((conversation, _)) = antigravity_alias(file) {
            times
                .entry(conversation.to_owned())
                .and_modify(|time: &mut SystemTime| *time = (*time).max(file.modified))
                .or_insert(file.modified);
        }
    }
    times
}

pub type CandidateOrder = (
    Reverse<SystemTime>,
    Reverse<SystemTime>,
    usize,
    Reverse<bool>,
);

/// Node's candidate order: alias time, then the file's own time, then discovery order; a full
/// Antigravity transcript precedes its compact sibling. Antigravity journal rows share the
/// database directory, so all of them take the newest one's time.
pub fn candidate_order<'a>(
    files: impl Iterator<Item = &'a Transcript> + Clone,
) -> Box<dyn Fn(&Transcript) -> CandidateOrder> {
    let is_journal = |file: &Transcript| {
        crate::orca_journal::is_orca_journal_path(&file.path.to_string_lossy()).is_some()
    };
    let times = antigravity_candidate_times(files.clone());
    let journal_time = files
        .filter(|file| file.agent == "antigravity" && is_journal(file))
        .map(|file| file.modified)
        .max();
    Box::new(move |file| {
        if is_journal(file) {
            let time = journal_time.filter(|_| file.agent == "antigravity");
            return (
                Reverse(time.unwrap_or(file.modified)),
                Reverse(file.modified),
                usize::MAX - 1,
                Reverse(false),
            );
        }
        let provider = provider_order(file.agent);
        match antigravity_alias(file) {
            // Siblings share one time so that `full` decides between them.
            Some((conversation, full)) => {
                let time = times.get(conversation).copied().unwrap_or(file.modified);
                (Reverse(time), Reverse(time), provider, Reverse(full))
            }
            None => (
                Reverse(file.modified),
                Reverse(file.modified),
                provider,
                Reverse(false),
            ),
        }
    })
}

#[derive(Default)]
struct ScanRows {
    rows: Vec<Option<Value>>,
    antigravity: HashMap<PathBuf, usize>,
    len: usize,
}

impl ScanRows {
    fn add(&mut self, row: Value) {
        if row["agent"] == "antigravity" {
            if let Some(path) = row["filePath"].as_str().map(Path::new) {
                if let Some((conversation, _)) = provider_transcript::antigravity_layout(path) {
                    if let Some(previous) = self.antigravity.get_mut(conversation) {
                        let best = self.rows[*previous].as_ref().expect("scan alias");
                        let rank = |row: &Value| {
                            let path = Path::new(row["filePath"].as_str().unwrap_or_default());
                            (
                                row["messageCount"].as_u64().unwrap_or_default() > 0,
                                path.ends_with("transcript_full.jsonl")
                                    || path
                                        .parent()
                                        .is_some_and(|parent| parent.ends_with("transcript_full")),
                                sort_time(row).to_owned(),
                            )
                        };
                        if rank(&row) <= rank(best) {
                            return;
                        }
                        self.rows[*previous] = None;
                        *previous = self.rows.len();
                        self.len -= 1;
                    } else {
                        self.antigravity
                            .insert(conversation.to_owned(), self.rows.len());
                    }
                }
            }
        }
        self.rows.push(Some(row));
        self.len += 1;
    }

    fn into_rows(self) -> Vec<Value> {
        self.rows.into_iter().flatten().collect()
    }
}

fn limit(value: &Value, default: usize) -> usize {
    value
        .as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .filter(|n| *n > 0)
        .unwrap_or(default)
}

fn known_scope(cwd: &str, scopes: &[String]) -> bool {
    let cwd = scope_path(cwd);
    scopes.iter().any(|scope| {
        cwd == *scope
            || cwd
                .strip_prefix(scope)
                .is_some_and(|tail| scope == "/" || tail.starts_with('/'))
    })
}

fn scope_path(path: &str) -> String {
    let path = path.replace('\\', "/").nfc().collect::<String>();
    if path == "/" {
        path
    } else {
        path.trim_end_matches('/').to_owned()
    }
}

fn prefixes(scopes: &[String]) -> HashSet<String> {
    scopes
        .iter()
        .flat_map(|path| [path.clone(), path.nfd().collect()])
        .flat_map(|path| {
            let encoded: String = path
                .encode_utf16()
                .map(|c| {
                    let ascii = u8::try_from(c).ok().filter(u8::is_ascii_alphanumeric);
                    ascii.map_or('-', |c| c.to_ascii_lowercase() as char)
                })
                .collect();
            if encoded.len() > 200 {
                vec![encoded[..200].to_owned(), encoded]
            } else {
                vec![encoded]
            }
        })
        .collect()
}

fn bucket_in_scope(path: &Path, prefixes: &HashSet<String>) -> bool {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    let name = name.to_lowercase();
    prefixes.iter().any(|prefix| {
        name == *prefix
            || name
                .strip_prefix(prefix)
                .is_some_and(|tail| prefix == "-" || tail.starts_with('-'))
    })
}

fn representative_cwd(files: &[Transcript]) -> Option<String> {
    for file in files.iter().take(3) {
        let mut cwd = None;
        let mut count = 0;
        let _ = records(&file.path, 10 * 1024 * 1024, |line| {
            count += 1;
            let row: Value = serde_json::from_str(line).unwrap_or_default();
            cwd = field(&row["cwd"]).map(str::to_owned);
            cwd.is_none() && count < 200
        });
        if cwd.is_some() {
            return cwd;
        }
    }
    None
}

#[derive(Default)]
struct Work {
    files: usize,
    total: usize,
    done: usize,
    skipped: usize,
    bytes: usize,
    providers: Vec<(&'static str, usize, usize, usize, usize)>,
}

impl Work {
    fn snapshot(&self) -> Value {
        let read = json!({"done":self.done,"total":self.total,"skipped":self.skipped});
        let agents: Vec<_> = if self.providers.is_empty() {
            (self.files > 0 || self.total > 0).then(|| json!({"agent":"claude","files":self.files,"databases":0,"walking":false,"read":read})).into_iter().collect()
        } else {
            self.providers
                .iter()
                .map(|(agent, files, total, done, databases)| {
                    json!({
                        "agent":agent,"files":files,"databases":databases,"walking":false,
                        "read":{"total":total,"done":done,"skipped":total.saturating_sub(*done)}
                    })
                })
                .collect()
        };
        json!({"stage":"reading","agents":agents,"read":read,"contentBytesRead":self.bytes})
    }
}

#[derive(Default)]
struct ScanResults {
    issues: Vec<Value>,
    attempted: HashSet<PathBuf>,
    bytes: usize,
}

fn remember_issue(issues: &mut Vec<Value>, issue: Value) {
    if issues.len() < ISSUE_LIMIT - 1 {
        issues.push(issue);
    } else if issues.len() == ISSUE_LIMIT - 1 {
        let mut notice = json!({"agent":"claude","kind":"notice","path":"Agent Session History scan","messageCode":"issuesOmitted","message":"Additional scan issues were omitted."});
        if let Some(host) = issue.get("executionHostId") {
            notice["executionHostId"] = host.clone();
        }
        issues.push(notice);
    }
}

fn file_error(error: io::Error, path: &Path, action: &str) -> String {
    let (code, reason) = match error.kind() {
        io::ErrorKind::NotFound => ("ENOENT", "no such file or directory"),
        io::ErrorKind::PermissionDenied => ("EACCES", "permission denied"),
        _ => return error.to_string(),
    };
    format!("{code}: {reason}, {action} '{}'", path.display())
}

pub fn text_task(row: &Value) -> bool {
    if row["previewMessagesTruncated"] == true || row["messageCount"].as_u64().unwrap_or(0) > 6 {
        return false;
    }
    let mut users = row["previewMessages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|preview| preview["role"] == "user");
    let first = users.next().and_then(|preview| field(&preview["text"]));
    users.next().is_none()
        && first.is_some_and(|text| {
            [
                "Name this chat from the user's first request.",
                "Clean up text someone dictated by voice.",
            ]
            .iter()
            .any(|prefix| text.starts_with(prefix))
        })
}

fn title(row: &Value) -> Value {
    let mut title = json!({"agent":row["agent"],"sessionId":row["sessionId"],"title":row["title"]});
    if let Some(kind) = row.get("titleKind") {
        title["kind"] = kind.clone();
    }
    title
}

fn supported_agent(value: &Value) -> Option<&'static str> {
    let agent = value.as_str()?;
    ["claude", "opencode2"]
        .into_iter()
        .chain(FILE_PROVIDERS.map(|(agent, _, _)| agent))
        .find(|name| *name == agent)
}

pub fn provider_roots(
    options: &Value,
    agent: &'static str,
    key: &str,
    default_dir: &str,
) -> Result<Vec<PathBuf>, &'static str> {
    let root = if options[key].is_null() {
        std::env::var_os("HOME").map(|home| PathBuf::from(home).join(default_dir))
    } else {
        Some(local_path(&options[key]).ok_or(UNSUPPORTED)?.to_owned())
    };
    let mut roots: Vec<_> = root.into_iter().collect();
    if agent == "antigravity" {
        let home = local_path(&options["antigravityAppHome"]).map(Path::to_owned);
        if let Some(home) = home.as_ref().filter(|_| options[key].is_null()) {
            roots = vec![home.join(default_dir)];
        }
        if options["includeAntigravityIdeSessions"] == true {
            if options[key].is_null() || home.is_some() {
                if let Some(home) = home.or_else(|| std::env::var_os("HOME").map(PathBuf::from)) {
                    for origin in [".gemini/antigravity/brain", ".gemini/antigravity-ide/brain"] {
                        roots.push(home.join(origin));
                    }
                }
            }
            if let Some(managed) = local_path(&options["antigravityChatBrainDir"]) {
                roots.push(managed.to_owned());
            }
        }
    }
    if agent == "opencode" {
        if options[key].is_null() {
            if let Some(data) = std::env::var_os("XDG_DATA_HOME").filter(|value| !value.is_empty())
            {
                roots = vec![PathBuf::from(data).join("opencode/storage")];
            }
        }
        for data in options["opencodeAccountDataDirs"]
            .as_array()
            .into_iter()
            .flatten()
        {
            let storage = local_path(data).ok_or(UNSUPPORTED)?.join("storage");
            if !roots.contains(&storage) {
                roots.push(storage);
            }
        }
        for root in &mut roots {
            root.push("session");
        }
    }
    if agent == "codex" {
        if options[key].is_null() {
            if let Some(home) = std::env::var_os("CODEX_HOME") {
                roots = vec![PathBuf::from(home).join("sessions")];
            }
        }
        for path in options["additionalCodexSessionsDirs"]
            .as_array()
            .into_iter()
            .flatten()
        {
            let path = local_path(path).ok_or(UNSUPPORTED)?.to_owned();
            if !roots.contains(&path) {
                roots.push(path);
            }
        }
    }
    Ok(roots)
}

pub fn provider_files(
    root: &Path,
    agent: &'static str,
    cancelled: &impl Fn() -> bool,
) -> Result<Vec<Transcript>, &'static str> {
    static ARTIFACT: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?i)^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_[a-f0-9-]{36}$")
            .unwrap()
    });
    if agent == "antigravity" {
        return antigravity_files(root, cancelled);
    }
    let mut output = Vec::new();
    let mut stack = vec![(root.to_owned(), 0)];
    while let Some((directory, depth)) = stack.pop() {
        for entry in entries(&directory) {
            if cancelled() {
                return Err(CANCELLED);
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() && depth < 64 {
                let name = entry.file_name();
                if agent == "gemini" && (depth > 1 || depth == 1 && name != "chats")
                    || matches!(agent, "pi" | "omp")
                        && depth > 0
                        && ARTIFACT.is_match(&name.to_string_lossy())
                {
                    continue;
                }
                stack.push((entry.path(), depth + 1));
            } else if kind.is_file()
                && (agent != "gemini" || directory.ends_with("chats"))
                && provider_transcript::extensions(agent, &entry.path())
            {
                if let Ok(mut file) = entry
                    .metadata()
                    .and_then(|stat| Transcript::new(entry.path(), &stat))
                {
                    file.agent = agent;
                    file.root = Some(root.to_owned());
                    output.push(file);
                }
            }
        }
    }
    Ok(output)
}

fn antigravity_files(
    root: &Path,
    cancelled: &impl Fn() -> bool,
) -> Result<Vec<Transcript>, &'static str> {
    let mut output = Vec::new();
    for conversation in entries(root) {
        if cancelled() {
            return Err(CANCELLED);
        }
        if !conversation.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let system = conversation.path().join(".system_generated");
        let Some(system) = entries(&conversation.path()).find(|entry| {
            entry.path() == system && entry.file_type().is_ok_and(|kind| kind.is_dir())
        }) else {
            continue;
        };
        let Some(logs) = entries(&system.path()).find(|entry| {
            entry.file_name() == "logs" && entry.file_type().is_ok_and(|kind| kind.is_dir())
        }) else {
            continue;
        };
        let mut monolithic = false;
        let mut chunks = None;
        for entry in entries(&logs.path()) {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() && entry.file_name() == "chunks" {
                chunks = Some(entry.path());
            } else if kind.is_file()
                && provider_transcript::antigravity_layout(&entry.path()).is_some()
            {
                monolithic = true;
                if let Ok(mut file) = entry
                    .metadata()
                    .and_then(|stat| Transcript::new(entry.path(), &stat))
                {
                    file.agent = "antigravity";
                    file.root = Some(root.to_owned());
                    output.push(file);
                }
            }
        }
        let Some(chunks) = chunks.filter(|_| !monolithic) else {
            continue;
        };
        let mut selected = None;
        for kind in ["transcript_full", "transcript"] {
            let mut anchor = None;
            let mut newest = std::time::UNIX_EPOCH;
            let mut nonempty = false;
            let mut series: Vec<_> = entries(&chunks.join(kind))
                .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
                .filter(|entry| provider_transcript::antigravity_layout(&entry.path()).is_some())
                .collect();
            series.sort_by_cached_key(|entry| provider_transcript::chunk_sort_key(&entry.path()));
            for entry in series {
                if let Ok(stat) = entry.metadata() {
                    if let Ok(file) = Transcript::new(entry.path(), &stat) {
                        newest = newest.max(file.modified);
                        nonempty |= stat.len() > 0;
                        anchor.get_or_insert(file);
                    }
                }
            }
            if let Some(mut file) = anchor {
                file.agent = "antigravity";
                file.root = Some(root.to_owned());
                file.modified = newest;
                if nonempty {
                    selected = Some(file);
                    break;
                }
                selected.get_or_insert(file);
            }
        }
        output.extend(selected);
    }
    Ok(output)
}

impl ClaudeScanner {
    pub fn configure_cache(&mut self, config: &Value) {
        self.persistent = ParseCache::configure(config);
    }

    pub fn invalidate(&mut self, paths: &Value) {
        self.titles.clear();
        self.scope_cwds.clear();
        if let (Some(cache), Some(paths)) = (&self.persistent, paths.as_array()) {
            for path in paths.iter().filter_map(Value::as_str) {
                cache.invalidate(path);
            }
        }
        self.parsed.retain(|(path, _, _, _, _)| {
            !paths
                .as_array()
                .into_iter()
                .flatten()
                .any(|value| value.as_str().is_some_and(|value| path == Path::new(value)))
        });
    }

    fn cache_title(&mut self, row: &Value) {
        let id = format!(
            "{}:{}",
            row["agent"].as_str().unwrap_or_default(),
            row["sessionId"].as_str().unwrap_or_default()
        );
        if let Some(index) = self.titles.iter().position(|(key, _)| key == &id) {
            self.titles.remove(index);
        }
        self.titles.push_back((id, title(row)));
        if self.titles.len() > CACHE_LIMIT {
            self.titles.pop_front();
        }
    }

    fn lookup_parse(&mut self, file: &Transcript) -> Option<ParsedTranscript> {
        if file.agent != "claude"
            || file.root.is_none()
                && crate::orca_journal::is_orca_journal_path(&file.path.to_string_lossy()).is_some()
        {
            return None;
        }
        let size = fs::metadata(&file.path).ok()?.len();
        if let Some(index) = self
            .parsed
            .iter()
            .position(|(path, modified, cached_size, _, _)| {
                path == &file.path && modified == &file.modified && *cached_size == size
            })
        {
            let entry = self.parsed.remove(index).expect("cached transcript");
            let reply = (refreshed_subagent_count(file, entry.3.clone()), 0, entry.4);
            self.parsed.push_back(entry);
            return Some(reply);
        }
        let cached = self
            .persistent
            .as_ref()
            .and_then(|cache| cache.get(file, size));
        cached.map(|row| (refreshed_subagent_count(file, row), 0, false))
    }

    fn store_parse(&mut self, file: &Transcript, parsed: &ParsedTranscript) {
        if file.agent != "claude" || parsed.1 == 0 {
            return;
        }
        let Ok(stat) = fs::metadata(&file.path) else {
            return;
        };
        if stat.modified().ok() != Some(file.modified) {
            return;
        }
        let size = stat.len();
        let (row, _, skipped) = parsed;
        if let Some(cache) = self.persistent.as_ref().filter(|_| !skipped) {
            cache.put(file, size, row);
        }
        self.parsed.retain(|(path, _, _, _, _)| path != &file.path);
        self.parsed.push_back((
            file.path.clone(),
            file.modified,
            size,
            row.clone(),
            *skipped,
        ));
        if self.parsed.len() > CACHE_LIMIT {
            self.parsed.pop_front();
        }
    }

    fn parse_file(file: &Transcript, folder_paths: Option<&Value>) -> io::Result<ParsedTranscript> {
        if let Some((db, sid)) =
            crate::orca_journal::is_orca_journal_path(&file.path.to_string_lossy())
        {
            return crate::orca_journal::read_session(
                Path::new(db),
                sid,
                false,
                false,
                folder_paths,
            )
            .map(|(row, _)| (row, 0, false))
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "journal session missing"));
        }
        if file.agent == "opencode2" {
            return opencode2::parse(&file.path, None, "local", false).map(|row| (row, 0, false));
        }
        if file.agent != "claude" {
            return provider_transcript::parse_provider(file.agent, file, "local", false);
        }
        parse(file, "local", false, true)
    }

    fn cached_parse(&mut self, file: &Transcript) -> io::Result<ParsedTranscript> {
        if let Some(parsed) = self.lookup_parse(file) {
            return Ok(parsed);
        }
        let parsed = Self::parse_file(file, None)?;
        self.store_parse(file, &parsed);
        Ok(parsed)
    }

    fn scan_file(
        file: &Transcript,
        parsed: io::Result<ParsedTranscript>,
        host: &str,
        state: &mut ScanResults,
    ) -> Option<Value> {
        state.attempted.insert(file.path.clone());
        match parsed {
            Ok((mut row, bytes, skipped)) => {
                state.bytes += bytes;
                if row.is_null() {
                    return None;
                }
                if text_task(&row) {
                    return None;
                }
                if skipped
                    && [
                        "messageCount",
                        "queuedMessageCount",
                        "subagentTranscriptCount",
                    ]
                    .iter()
                    .all(|key| row[key].as_u64() == Some(0))
                {
                    remember_issue(
                        &mut state.issues,
                        json!({
                            "agent":"claude","executionHostId":host,"path":file.path,
                            "message":"A Claude conversation is too large to load in Session History. Try resuming it in Claude directly.",
                            "messageCode":"transcriptTooLarge","messageParams":{"label":"Claude"}
                        }),
                    );
                }
                if host != "local" {
                    row["executionHostId"] = json!(host);
                    row["id"] = json!(format!(
                        "{host}:{}:{}:{}",
                        row["agent"].as_str().unwrap_or_default(),
                        row["sessionId"].as_str().unwrap_or_default(),
                        file.path.display()
                    ));
                }
                Some(row)
            }
            Err(error) => {
                remember_issue(
                    &mut state.issues,
                    json!({"agent":file.agent,"executionHostId":host,"path":file.path,"message":file_error(error,&file.path,"open")}),
                );
                None
            }
        }
    }

    pub fn scan(
        &mut self,
        options: &Value,
        cancelled: impl Fn() -> bool + Send + Sync,
        mut progress: impl FnMut(Value),
        mut session_found: impl FnMut(&Value),
    ) -> Result<(Value, Vec<Value>), &'static str> {
        if needs_node(options) {
            return Err(UNSUPPORTED);
        }
        let start = Instant::now();
        let mut reported = start;
        progress(
            json!({"stage":"finding","agents":[{"agent":"claude","files":0,"databases":0,"walking":true}],"read":{"done":0,"total":0},"contentBytesRead":0}),
        );
        let cap = if options["unlimited"] == true {
            usize::MAX
        } else {
            limit(&options["limit"], 1000)
        };
        let per_root = if options["unlimited"] == true {
            usize::MAX
        } else {
            limit(&options["limitPerAgent"], cap.saturating_mul(2))
        };
        let host = field(&options["executionHostId"]).unwrap_or("local");
        let scopes: Vec<_> = options["scopePaths"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(field)
            .map(scope_path)
            .collect();
        let only = options["scopeOnly"] == true && !scopes.is_empty();
        let prefixes = prefixes(&scopes);
        let mut identities = HashSet::new();
        let mut global = Vec::new();
        let mut verified = Vec::new();
        let mut unverified = Vec::new();
        let mut state = ScanResults::default();
        let mut provider_counts = HashMap::new();
        let databases = opencode2::db_paths(options);
        // Node walks every non-bucket file in a scoped scan and caps admitted sessions, not candidates.
        // ponytail: parses out-of-scope files too; add Node's head-cwd prefilter if scoped scans are slow.
        let mut walk = Vec::new();
        let mut recent = Vec::new();
        let mut sqlite_files = opencode2::discover(&databases);
        newest(&mut sqlite_files);
        sqlite_files.truncate(per_root);
        if !scopes.is_empty() {
            walk.extend(sqlite_files.iter().cloned());
            let listed: HashSet<_> = walk.iter().map(|file| file.path.clone()).collect();
            walk.extend(
                opencode2::discover_scoped(&databases, per_root, |cwd| known_scope(cwd, &scopes))
                    .into_iter()
                    .filter(|file| !listed.contains(&file.path)),
            );
        }
        if !sqlite_files.is_empty() {
            provider_counts.insert("opencode2", sqlite_files.len());
            if only {
                recent.extend(sqlite_files);
            } else {
                global.extend(sqlite_files);
            }
        }
        let cancelled_ref = &cancelled;
        let mut claude_files = Vec::new();
        let claude_roots = roots(options);
        let provider_results = std::thread::scope(|scope| {
            let handles: Vec<_> = FILE_PROVIDERS
                .iter()
                .map(|&(agent, key, default_dir)| {
                    scope.spawn(move || {
                        let mut files = Vec::new();
                        for root in provider_roots(options, agent, key, default_dir)? {
                            files.extend(provider_files(&root, agent, cancelled_ref)?);
                        }
                        Ok((agent, files))
                    })
                })
                .collect();
            let prefixes = &prefixes;
            let roots_per_worker = claude_roots.len().div_ceil(4).max(1);
            let claude_handles: Vec<_> = claude_roots
                .chunks(roots_per_worker)
                .map(|roots| {
                    scope.spawn(move || {
                        roots
                            .iter()
                            .map(|root| {
                                discover_claude_root(root, host, prefixes, only, cancelled_ref)
                            })
                            .collect::<Vec<_>>()
                    })
                })
                .collect();
            for handle in claude_handles {
                for discovered in handle.join().map_err(|_| CANCELLED)? {
                    let ClaudeRoot {
                        buckets,
                        identities: root_identities,
                        issues,
                    } = discovered?;
                    identities.extend(root_identities);
                    for issue in issues {
                        remember_issue(&mut state.issues, issue);
                    }
                    let mut root_files = Vec::new();
                    for ClaudeBucket {
                        scoped_path,
                        mut files,
                    } in buckets
                    {
                        if let Some(path) = scoped_path {
                            newest(&mut files);
                            if !self.scope_cwds.contains_key(&path) {
                                if let Some(cwd) = representative_cwd(&files) {
                                    if self.scope_cwds.len() >= CACHE_LIMIT {
                                        self.scope_cwds.clear();
                                    }
                                    self.scope_cwds.insert(path.clone(), cwd);
                                }
                            }
                            if self
                                .scope_cwds
                                .get(&path)
                                .is_some_and(|cwd| known_scope(cwd, &scopes))
                            {
                                verified.extend(files.iter().cloned());
                            } else if only {
                                unverified.extend(files.iter().cloned());
                            }
                        }
                        if !only {
                            root_files.extend(files);
                        }
                    }
                    newest(&mut root_files);
                    root_files.truncate(per_root);
                    claude_files.extend(root_files);
                }
            }
            Ok::<_, &'static str>(
                handles
                    .into_iter()
                    .map(|handle| handle.join().unwrap_or(Err(CANCELLED)))
                    .collect::<Vec<_>>(),
            )
        })?;
        for res in provider_results {
            let (agent, mut files) = res?;
            if !files.is_empty() {
                provider_counts.insert(agent, files.len());
            }
            newest(&mut files);
            let mut older = files.split_off(files.len().min(per_root));
            if agent == "opencode" {
                crate::opencode::without_database_copies(&mut files, &databases);
                crate::opencode::without_database_copies(&mut older, &databases);
            }
            if !scopes.is_empty() {
                walk.extend(files.iter().cloned().chain(older));
            }
            if only {
                recent.extend(files);
            } else {
                global.extend(files);
            }
        }
        global.extend(claude_files);
        if let Some(db_path) = options["orcaJournalDbPath"].as_str().map(Path::new) {
            let journal = crate::orca_journal::discover_rows(db_path, |agent, id| {
                (!matches!(agent, "devin" | "cursor")
                    && scopes.is_empty()
                    && (if agent == "claude" {
                        identities.len()
                    } else {
                        *provider_counts.get(agent).unwrap_or(&0)
                    }) >= per_root)
                    || global
                        .iter()
                        .chain(&verified)
                        .chain(&unverified)
                        .chain(&recent)
                        .any(|file| crate::orca_journal::native_covers(file, agent, id))
            });
            let journal = journal.unwrap_or_default();
            if !scopes.is_empty() {
                walk.extend(journal.iter().cloned());
            }
            if only {
                recent.extend(journal);
            } else {
                global.extend(journal);
            }
        }
        let sort_key = candidate_order(global.iter());
        let candidate_time = |file: &Transcript| sort_key(file).0 .0;
        global.sort_by_cached_key(&sort_key);
        global.truncate(cap.saturating_mul(2));
        newest(&mut recent);
        recent.truncate(cap.saturating_mul(2));
        let sort_walk = candidate_order(walk.iter());
        walk.sort_by_cached_key(&sort_walk);
        let mut owned = HashSet::new();
        owned.extend(
            global
                .iter()
                .chain(&verified)
                .chain(&unverified)
                .chain(&recent)
                .chain(&walk)
                .map(|file| file.path.clone()),
        );
        let mut work = Work {
            files: identities.len() + provider_counts.values().sum::<usize>(),
            total: owned.len(),
            ..Work::default()
        };
        let (send, receive) =
            mpsc::channel::<(Transcript, mpsc::Sender<io::Result<ParsedTranscript>>)>();
        let receive = Mutex::new(receive);
        let (rows, verified) = std::thread::scope(|scope| {
            let send = send;
            let receive = &receive;
            let folder_paths = options.get("folderWorkspacePathsById");
            for _ in 0..4 {
                scope.spawn(move || loop {
                    let job = receive.lock().expect("parse queue").recv();
                    let Ok((file, reply)) = job else { break };
                    let parsed = Self::parse_file(&file, folder_paths);
                    let _ = reply.send(parsed);
                });
            }
            let parse_batch = |scanner: &mut Self, files: &[Transcript]| {
                let pending: Vec<_> = files
                    .iter()
                    .map(|file| {
                        if let Some(parsed) = scanner.lookup_parse(file) {
                            return Ok(parsed);
                        }
                        let (reply, result) = mpsc::channel();
                        send.send((file.clone(), reply)).expect("parse worker");
                        Err(result)
                    })
                    .collect();
                files
                    .iter()
                    .zip(pending)
                    .map(|(file, pending)| match pending {
                        Ok(parsed) => Ok(parsed),
                        Err(result) => {
                            let parsed = result.recv().expect("parse result");
                            if let Ok(parsed) = &parsed {
                                scanner.store_parse(file, parsed);
                            }
                            parsed
                        }
                    })
                    .collect::<Vec<_>>()
            };
            let mut rows = ScanRows::default();
            let mut at = 0;
            while at < global.len() {
                if cancelled() {
                    return Err(CANCELLED);
                }
                let next_modified = iso(candidate_time(&global[at]).into());
                if rows.len >= cap
                    && rows
                        .rows
                        .iter()
                        .flatten()
                        .filter(|row| sort_time(row) > next_modified.as_str())
                        .take(cap)
                        .count()
                        == cap
                {
                    break;
                }
                let take = PARSE_BATCH_SIZE
                    .min(cap.saturating_sub(rows.len).max(1))
                    .min(global.len() - at);
                let batch = &global[at..at + take];
                for (file, parsed) in batch.iter().zip(parse_batch(self, batch)) {
                    if let Some(row) = Self::scan_file(file, parsed, host, &mut state) {
                        session_found(&row);
                        rows.add(row);
                    }
                }
                at += take;
                if reported.elapsed() >= Duration::from_secs(1) {
                    work.done = state.attempted.len();
                    work.bytes = state.bytes;
                    progress(work.snapshot());
                    reported = Instant::now();
                }
            }
            let mut rows = rows.into_rows();
            rows.sort_by(|a, b| sort_time(b).cmp(sort_time(a)));
            rows.truncate(cap);
            let kept: HashSet<_> = rows
                .iter()
                .filter_map(|row| row["filePath"].as_str().map(PathBuf::from))
                .collect();
            let scope_cap = if only { cap.saturating_mul(2) } else { cap };
            for files in [&mut verified, &mut unverified] {
                files.retain(|file| !kept.contains(&file.path));
                newest(files);
                files.truncate(scope_cap);
            }
            verified.extend(unverified);
            verified.append(&mut recent);
            newest(&mut verified);
            let mut merged = ScanRows::default();
            for row in rows {
                merged.add(row);
            }
            for batch in verified.chunks(PARSE_BATCH_SIZE) {
                if cancelled() {
                    return Err(CANCELLED);
                }
                for (file, parsed) in batch.iter().zip(parse_batch(self, batch)) {
                    if let Some(row) = Self::scan_file(file, parsed, host, &mut state) {
                        if !only || field(&row["cwd"]).is_some_and(|cwd| known_scope(cwd, &scopes))
                        {
                            session_found(&row);
                            merged.add(row);
                        }
                    }
                }
                if reported.elapsed() >= Duration::from_secs(1) {
                    work.done = state.attempted.len();
                    work.bytes = state.bytes;
                    progress(work.snapshot());
                    reported = Instant::now();
                }
            }
            let listed: HashSet<String> = merged
                .rows
                .iter()
                .flatten()
                .filter_map(|row| row["id"].as_str().map(str::to_owned))
                .collect();
            let retained: HashSet<PathBuf> = merged
                .rows
                .iter()
                .flatten()
                .filter_map(|row| row["filePath"].as_str().map(PathBuf::from))
                .collect();
            let mut pending = Vec::new();
            for file in &walk {
                if retained.contains(&file.path) {
                    state.attempted.insert(file.path.clone());
                } else {
                    pending.push(file.clone());
                }
            }
            let mut found = ScanRows::default();
            for batch in pending.chunks(PARSE_BATCH_SIZE) {
                if cancelled() {
                    return Err(CANCELLED);
                }
                let next_modified = iso(sort_walk(&batch[0]).0 .0.into());
                if found.len >= cap
                    && found
                        .rows
                        .iter()
                        .flatten()
                        .filter(|row| sort_time(row) > next_modified.as_str())
                        .take(cap)
                        .count()
                        >= cap
                {
                    break;
                }
                for (file, parsed) in batch.iter().zip(parse_batch(self, batch)) {
                    if let Some(row) = Self::scan_file(file, parsed, host, &mut state) {
                        if field(&row["cwd"]).is_some_and(|cwd| known_scope(cwd, &scopes))
                            && row["id"].as_str().is_some_and(|id| !listed.contains(id))
                        {
                            session_found(&row);
                            found.add(row);
                        }
                    }
                }
                if reported.elapsed() >= Duration::from_secs(1) {
                    work.done = state.attempted.len();
                    work.bytes = state.bytes;
                    progress(work.snapshot());
                    reported = Instant::now();
                }
            }
            let mut found = found.into_rows();
            found.sort_by(|a, b| sort_time(b).cmp(sort_time(a)));
            found.truncate(cap);
            for row in found {
                merged.add(row);
            }
            let mut rows = merged.into_rows();
            rows.sort_by(|a, b| sort_time(b).cmp(sort_time(a)));
            if only {
                rows.truncate(cap);
            }
            drop(send);
            Ok((rows, verified))
        })?;
        for row in &rows {
            self.cache_title(row);
        }
        work.done = state.attempted.len();
        if !provider_counts.is_empty() {
            provider_counts.insert("claude", identities.len());
            for agent in [
                "claude",
                "codex",
                "pi",
                "omp",
                "gemini",
                "antigravity",
                "opencode",
                "opencode2",
            ] {
                let Some(files) = provider_counts.get(agent).filter(|files| **files > 0) else {
                    continue;
                };
                let paths: HashSet<_> = global
                    .iter()
                    .chain(&verified)
                    .chain(&walk)
                    .filter(|file| file.agent == agent)
                    .map(|file| &file.path)
                    .collect();
                let done = paths
                    .iter()
                    .filter(|path| state.attempted.contains(**path))
                    .count();
                work.providers.push((
                    agent,
                    if agent == "opencode2" { 0 } else { *files },
                    paths.len(),
                    done,
                    if agent == "opencode2" {
                        databases.len()
                    } else {
                        0
                    },
                ));
            }
        }
        work.skipped = work.total.saturating_sub(work.done);
        work.bytes = state.bytes;
        let value = json!({
            "result":{"sessions":[],"issues":state.issues,"scannedAt":iso(SystemTime::now().into())},
            "durationMs":start.elapsed().as_secs_f64()*1000.0,
            "work":work.snapshot()
        });
        Ok((value, rows))
    }

    pub fn titles(&mut self, requests: &Value) -> Result<Value, &'static str> {
        let requests = requests.as_array().ok_or(UNSUPPORTED)?;
        if requests.iter().any(|request| {
            supported_agent(&request["agent"]).is_none()
                || (field(&request["transcriptPath"]).is_some()
                    && local_path(&request["transcriptPath"]).is_none())
        }) {
            return Err(UNSUPPORTED);
        }
        let mut titles = Vec::new();
        for request in requests.iter().take(64) {
            let Some(id) = request["sessionId"].as_str() else {
                continue;
            };
            let agent = supported_agent(&request["agent"]).expect("validated provider");
            let resolved = if let Some(path) = local_path(&request["transcriptPath"]) {
                fs::symlink_metadata(path)
                    .ok()
                    .filter(|stat| stat.is_file())
                    .and_then(|stat| Transcript::new(path.to_owned(), &stat).ok())
                    .and_then(|mut file| {
                        file.agent = agent;
                        self.cached_parse(&file).ok()
                    })
                    .map(|(row, _, _)| row)
                    .filter(|row| row["sessionId"] == id)
                    .map(|mut row| {
                        if agent == "antigravity" {
                            if let Some(named) = provider_transcript::antigravity_layout(path)
                                .and_then(|(conversation, _)| {
                                    conversation
                                        .parent()
                                        .filter(|brain| brain.ends_with("brain"))?
                                        .parent()
                                })
                                .and_then(|root| crate::antigravity_workspace::title(root, id))
                            {
                                row["title"] = json!(named);
                                row["titleKind"] = json!("named");
                            }
                        }
                        self.cache_title(&row);
                        title(&row)
                    })
            } else {
                self.titles
                    .iter()
                    .find(|(key, _)| key == &format!("{agent}:{id}"))
                    .map(|(_, title)| title.clone())
            };
            if let Some(resolved) = resolved.filter(|title| {
                title["title"]
                    != format!(
                        "{} {}",
                        provider_transcript::label(agent),
                        crate::claude_text::cut(id, 8)
                    )
            }) {
                titles.push(resolved);
            }
        }
        Ok(json!({"titles":titles}))
    }
}

pub fn first_prompt(request: &Value) -> Result<Value, &'static str> {
    if let Some((db, sid)) = request["filePath"]
        .as_str()
        .and_then(crate::orca_journal::is_orca_journal_path)
    {
        if local_path(&json!(db)).is_none() {
            return Err(UNSUPPORTED);
        }
        let prompt = crate::orca_journal::read_session(Path::new(db), sid, true, false, None)
            .and_then(|(row, _)| row.get("firstUserPrompt").cloned());
        return Ok(json!({"prompt":prompt}));
    }
    let agent = supported_agent(&request["agent"]).ok_or(UNSUPPORTED)?;
    if field(&request["filePath"]).is_some() && local_path(&request["filePath"]).is_none() {
        return Err(UNSUPPORTED);
    }
    let prompt = if request["executionHostId"]
        .as_str()
        .is_none_or(|host| host == "local")
    {
        local_path(&request["filePath"]).and_then(|path| {
            if agent == "opencode2" {
                return opencode2::parse(path, request["sessionId"].as_str(), "local", true)
                    .ok()
                    .and_then(|row| row.get("firstUserPrompt").cloned());
            }
            let file = Transcript::new(path.to_owned(), &fs::metadata(path).ok()?).ok()?;
            let (row, _, _) = if agent == "claude" {
                parse(&file, "local", true, false)
            } else {
                provider_transcript::parse_provider(agent, &file, "local", true)
            }
            .ok()?;
            row.get("firstUserPrompt").cloned()
        })
    } else {
        None
    };
    Ok(json!({"prompt":prompt}))
}

fn statuses(parent: &Path) -> HashMap<String, String> {
    let mut statuses = HashMap::new();
    let _ = records(parent, 10 * 1024 * 1024, |line| {
        if !line.contains("<task-notification>")
            && !(line.contains("\"toolUseResult\"") && line.contains("\"agentId\""))
        {
            return true;
        }
        let row: Value = serde_json::from_str(line).unwrap_or_default();
        let content = &row["message"]["content"];
        let message = parts(content)
            .filter_map(title_part)
            .collect::<Vec<_>>()
            .join(" ");
        let text = field(&row["content"]).unwrap_or_else(|| trim(&message));
        if text.starts_with("<task-notification>") {
            let status_area = text
                .split_once("<summary>")
                .map_or(text, |(before, _)| before);
            if let (Some(id), Some(status)) = (
                between(text, "<task-id>", "</task-id>"),
                between(status_area, "<status>", "</status>"),
            ) {
                if !trim(id).is_empty()
                    && !status.is_empty()
                    && status.bytes().all(|c| c.is_ascii_lowercase() || c == b'_')
                {
                    statuses.insert(trim(id).to_owned(), status.to_owned());
                }
            }
        } else if let (Some(id), Some(status)) = (
            field(&row["toolUseResult"]["agentId"]),
            field(&row["toolUseResult"]["status"]),
        ) {
            statuses.insert(id.to_owned(), status.to_owned());
        }
        true
    });
    statuses
}

pub fn subagents(request: &Value) -> Result<Value, &'static str> {
    if request["agent"] == "omp" {
        let parent_path = local_path(&request["parentFilePath"]).ok_or(UNSUPPORTED)?;
        let parent = Transcript {
            path: parent_path.to_owned(),
            modified: SystemTime::UNIX_EPOCH,
            agent: "omp",
            root: None,
            revision: None,
        };
        let mut rows = Vec::new();
        let mut issues = Vec::new();
        for entry in provider_transcript::omp_children(parent_path) {
            let path = entry.path();
            match entry
                .metadata()
                .and_then(|stat| Transcript::new(path.clone(), &stat))
                .and_then(|file| provider_transcript::parse_provider("omp", &file, "local", false))
            {
                Ok((mut row, _, _)) => {
                    row["title"] = json!(path.file_stem().and_then(|name| name.to_str()));
                    row["subagent"] =
                        json!({"parentSessionId":parent.id(),"agentType":null,"status":null});
                    rows.push(row);
                }
                Err(error) => remember_issue(
                    &mut issues,
                    json!({"agent":"omp","path":path,"message":file_error(error,&path,"open")}),
                ),
            }
        }
        rows.sort_by(|a, b| sort_time(b).cmp(sort_time(a)));
        return Ok(json!({"sessions":rows,"issues":issues}));
    }
    if request["agent"] != "claude" {
        return Err(UNSUPPORTED);
    }
    let parent_path = local_path(&request["parentFilePath"]).ok_or(UNSUPPORTED)?;
    let parent = Transcript {
        path: parent_path.to_owned(),
        modified: SystemTime::UNIX_EPOCH,
        agent: "claude",
        root: None,
        revision: None,
    };
    let entries: Vec<_> = children(&parent).collect();
    let statuses = if entries.is_empty() {
        HashMap::new()
    } else {
        statuses(parent_path)
    };
    let mut rows = Vec::new();
    let mut issues = Vec::new();
    for entry in entries {
        let path = entry.path();
        let result = entry
            .metadata()
            .and_then(|stat| Transcript::new(path.clone(), &stat))
            .and_then(|file| parse(&file, "local", false, false).map(|(row, _, _)| (file, row)));
        let (file, mut row) = match result {
            Ok(result) => result,
            Err(error) => {
                remember_issue(
                    &mut issues,
                    json!({"agent":"claude","path":path,"message":file_error(error,&path,"open")}),
                );
                continue;
            }
        };
        let id = path
            .file_stem()
            .and_then(|name| name.to_str())
            .and_then(|name| name.strip_prefix("agent-"))
            .unwrap_or_default();
        let status = match statuses.get(id).map(String::as_str) {
            Some("completed") => Some("completed"),
            Some("failed") => Some("failed"),
            Some("killed" | "stopped") => Some("stopped"),
            _ if file.modified.elapsed().unwrap_or_default() <= Duration::from_secs(300) => {
                Some("running")
            }
            _ => None,
        };
        let meta: Value = fs::read(path.with_extension("meta.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        if let Some(description) =
            field(&meta["description"]).and_then(|description| normalized([description], 96))
        {
            row["title"] = json!(description);
        }
        row["subagent"] = json!({"parentSessionId":parent.id(),"agentType":field(&meta["agentType"]),"status":status});
        rows.push(row);
    }
    rows.sort_by(|a, b| sort_time(b).cmp(sort_time(a)));
    Ok(json!({"sessions":rows,"issues":issues}))
}

#[cfg(test)]
mod devin_cli_dir_tests {
    use super::devin_cli_dir;
    use std::ffi::OsString;
    use std::path::PathBuf;

    #[test]
    fn devin_cli_dir_follows_node_overrides() {
        let os = |value: &str| Some(OsString::from(value));
        assert_eq!(
            devin_cli_dir(os("/devin"), None, os("/home/u")),
            Some(PathBuf::from("/devin"))
        );
        assert_eq!(
            devin_cli_dir(os("relative"), None, os("/home/u")),
            Some(PathBuf::from("/home/u/.local/share/devin/cli"))
        );
        assert_eq!(
            devin_cli_dir(None, os("/xdg"), os("/home/u")),
            Some(PathBuf::from("/xdg/devin/cli"))
        );
    }
}

#[cfg(test)]
mod subagent_recount_tests {
    use super::*;

    #[test]
    fn zero_message_parent_hits_recount_late_subagents() {
        let dir = std::env::temp_dir().join(format!("claude-recount-{}", uuid::Uuid::new_v4()));
        let parent_path = dir.join("parent.jsonl");
        let subagents = dir.join("parent").join("subagents");
        std::fs::create_dir_all(&subagents).unwrap();
        std::fs::write(subagents.join("agent-late.jsonl"), "{}\n").unwrap();
        let file = Transcript {
            path: parent_path,
            modified: std::time::SystemTime::UNIX_EPOCH,
            agent: "claude",
            root: None,
            revision: None,
        };
        let zero = refreshed_subagent_count(
            &file,
            json!({"messageCount": 0, "subagentTranscriptCount": 0}),
        );
        let busy = refreshed_subagent_count(
            &file,
            json!({"messageCount": 3, "subagentTranscriptCount": 0}),
        );
        std::fs::remove_dir_all(dir).unwrap();
        assert_eq!(zero["subagentTranscriptCount"], 1);
        assert_eq!(busy["subagentTranscriptCount"], 0);
    }
}
