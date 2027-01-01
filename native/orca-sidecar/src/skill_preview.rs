use serde::Serialize;
use std::fs::File;
use std::io::{self, Read};
#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;
use platform::{child, pin_root};
#[cfg(unix)]
use unix as platform;
#[cfg(windows)]
use windows as platform;

enum Kind {
    Directory,
    File,
    Skip,
    Unknown,
}

const MAX_BYTES: u64 = 1024 * 1024;
const MAX_ENTRIES: usize = 512;
const MAX_DEPTH: usize = 16;

fn segment(name: &str) -> bool {
    !name.is_empty()
        && !matches!(name, "." | "..")
        && !name.eq_ignore_ascii_case(".git")
        && !name.ends_with(['.', ' '])
        && !name.contains(['/', '\\', ':'])
        && !name.chars().any(char::is_control)
}

fn read_text(root: &File, relative: &str) -> io::Result<String> {
    let parts: Vec<_> = relative.split('/').collect();
    if parts.len() > MAX_DEPTH || !parts.iter().all(|name| segment(name)) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let (leaf, parents) = parts.split_last().ok_or(io::ErrorKind::InvalidInput)?;
    let dir = parents
        .iter()
        .try_fold(root.try_clone()?, |parent, name| child(&parent, name))?;
    let file = platform::open_file(&dir, leaf)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut text = String::new();
    file.take(MAX_BYTES + 1).read_to_string(&mut text)?;
    if text.len() as u64 > MAX_BYTES || text.contains('\0') {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(text)
}

#[derive(Serialize)]
struct Preview {
    content: Option<String>,
    files: Vec<String>,
    limited: bool,
}

impl Preview {
    fn list(&mut self, dir: &File, prefix: &str, depth: usize, left: &mut usize) -> io::Result<()> {
        platform::visit(dir, |name, kind| {
            if matches!(name, "." | "..") {
                return true;
            }
            if *left == 0 {
                self.limited = true;
                return false;
            }
            *left -= 1;
            if matches!(kind, Kind::Unknown) {
                self.limited = true;
            }
            if !segment(name) {
                return true;
            }
            let path = format!("{prefix}{name}");
            if path.len() > 4096 {
                self.limited = true;
                return true;
            }
            match kind {
                Kind::Directory if depth < MAX_DEPTH => {
                    if child(dir, name)
                        .and_then(|sub| self.list(&sub, &format!("{path}/"), depth + 1, left))
                        .is_err()
                    {
                        self.limited = true;
                    }
                }
                Kind::Directory => self.limited = true,
                Kind::File if path != self.files[0] => self.files.push(path),
                _ => {}
            }
            true
        })
    }
}

pub fn run() -> io::Result<()> {
    let mut args = std::env::args().skip(2);
    let root = pin_root(&args.next().ok_or(io::ErrorKind::InvalidInput)?)?;
    let entry = args.next().ok_or(io::ErrorKind::InvalidInput)?;
    if !entry.eq_ignore_ascii_case("SKILL.md") {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let selected = args.next();
    if selected.is_some() && !platform::open_file(&root, &entry)?.metadata()?.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut result = Preview {
        content: read_text(&root, selected.as_deref().unwrap_or(&entry)).ok(),
        files: Vec::new(),
        limited: false,
    };
    result.files.push(entry);
    let mut left = MAX_ENTRIES;
    result.list(&root, "", 1, &mut left)?;
    result.files[1..].sort_unstable();
    serde_json::to_writer(io::stdout().lock(), &result)?;
    Ok(())
}

#[cfg(test)]
#[path = "tests/skill_preview.rs"]
mod tests;
