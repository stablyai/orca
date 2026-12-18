use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{self, BufRead, Read, Write};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;

const MAX_INPUT: u64 = 64 * 1024;
const MAX_OUTPUT: usize = 256 * 1024;
const CAPABILITIES: &[&str] = &[
    #[cfg(not(target_os = "macos"))]
    "directory",
    #[cfg(target_os = "linux")]
    "socket-holders",
    "catalog",
];

#[derive(Deserialize)]
struct Request {
    id: u64,
    op: String,
    input: Value,
}

#[cfg(windows)]
fn on_fixed_drive(path: &std::path::Path) -> bool {
    use std::path::{Component, Prefix};

    #[link(name = "kernel32")]
    extern "system" {
        fn GetDriveTypeW(root: *const u16) -> u32;
    }
    const DRIVE_FIXED: u32 = 3;
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return false;
    };
    let root = [letter as u16, b':' as u16, b'\\' as u16, 0];
    // SAFETY: root is a NUL-terminated UTF-16 drive root valid for this call.
    unsafe { GetDriveTypeW(root.as_ptr()) == DRIVE_FIXED }
}

fn directory(input: Value) -> Option<Value> {
    let path = std::path::Path::new(input.as_str()?);
    if !path.is_absolute() {
        return None;
    }
    #[cfg(windows)]
    if !on_fixed_drive(path) {
        return None;
    }
    let entries = match std::fs::read_dir(path) {
        Ok(entries) => entries,
        Err(e) => {
            return Some(match e.kind() {
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => json!([]),
                _ => Value::Null,
            })
        }
    };
    let mut names = Vec::new();
    for entry in entries {
        if names.len() == 128 {
            return Some(Value::Null);
        }
        let Some(name) = entry.ok().and_then(|e| e.file_name().into_string().ok()) else {
            return Some(Value::Null);
        };
        if !name.is_ascii() {
            return Some(Value::Null);
        }
        names.push(name);
    }
    Some(json!(names))
}

fn dispatch(op: &str, input: Value) -> Option<Value> {
    match op {
        "directory" if !cfg!(target_os = "macos") => directory(input),
        #[cfg(target_os = "linux")]
        "socket-holders" => crate::socket_holders::list(input),
        "catalog" => crate::catalog::list(input),
        _ => None,
    }
}

fn reply(request: Request) -> io::Result<()> {
    let id = request.id;
    let mut line = match dispatch(&request.op, request.input) {
        Some(result) => serde_json::to_vec(&json!({"id": id, "result": result}))?,
        None => Vec::new(),
    };
    if line.is_empty() || line.len() > MAX_OUTPUT {
        line = serde_json::to_vec(&json!({"id": id, "unsupported": true}))?;
    }
    line.push(b'\n');
    let mut stdout = io::stdout().lock();
    stdout.write_all(&line)?;
    stdout.flush()
}

pub fn run() -> io::Result<()> {
    // Allow the client's full 16-call window to arrive before any of the four threads run.
    let (tx, rx) = mpsc::sync_channel::<Request>(16);
    let rx = Arc::new(Mutex::new(rx));
    for _ in 0..4 {
        let rx = rx.clone();
        thread::Builder::new().spawn(move || loop {
            let request = rx.lock().unwrap().recv();
            let Ok(request) = request else { break };
            if reply(request).is_err() {
                break;
            }
        })?;
    }
    writeln!(
        io::stdout(),
        "{}",
        json!({"version": 1, "operations": CAPABILITIES})
    )?;
    io::stdout().flush()?;
    let mut stdin = io::stdin().lock();
    let mut line = Vec::new();
    // The stdin owner never waits for filesystem I/O, even on shutdown with a stalled mount.
    loop {
        line.clear();
        if stdin
            .by_ref()
            .take(MAX_INPUT + 1)
            .read_until(b'\n', &mut line)?
            == 0
        {
            return Ok(());
        }
        if line.last() != Some(&b'\n') {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let request = serde_json::from_slice(&line)?;
        tx.try_send(request)
            .map_err(|_| io::ErrorKind::WouldBlock)?;
    }
}
