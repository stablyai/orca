use rustix::fs::{open, openat, Dir, FileType, Mode, OFlags};
use serde::Serialize;
use std::fs::File;
use std::io::{self, Read};
use std::os::unix::fs::MetadataExt;

const MAX_BYTES: u64 = 1024 * 1024;
const MAX_ENTRIES: usize = 512;
const MAX_DEPTH: usize = 16;
const DIRECTORY: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

fn segment(name: &str) -> bool {
    !name.is_empty()
        && !matches!(name, "." | ".." | ".git")
        && !name.ends_with(['.', ' '])
        && !name.contains(['/', '\\', ':'])
        && !name.chars().any(char::is_control)
}

// Only ever resolve one child of an already pinned directory, including the root walk.
fn child(parent: &File, name: &str) -> io::Result<File> {
    if !segment(name) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(openat(parent, name, DIRECTORY, Mode::empty())?.into())
}

fn pin_root(path: &str) -> io::Result<File> {
    let absolute = path.strip_prefix('/').ok_or(io::ErrorKind::InvalidInput)?;
    let root = File::from(open("/", DIRECTORY, Mode::empty())?);
    absolute
        .split('/')
        .try_fold(root, |dir, name| child(&dir, name))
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
    let flags =
        OFlags::RDONLY | OFlags::NONBLOCK | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NOCTTY;
    let file = File::from(openat(&dir, *leaf, flags, Mode::empty())?);
    let meta = file.metadata()?;
    if !meta.is_file() || meta.nlink() != 1 || meta.len() > MAX_BYTES {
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
    #[serde(skip_serializing_if = "Vec::is_empty")]
    files: Vec<String>,
    limited: bool,
}

impl Preview {
    fn list(&mut self, dir: &File, prefix: &str, depth: usize, left: &mut usize) -> io::Result<()> {
        for entry in Dir::read_from(dir)? {
            let entry = entry?;
            let Ok(name) = entry.file_name().to_str() else {
                continue;
            };
            if matches!(name, "." | "..") {
                continue;
            }
            if *left == 0 {
                self.limited = true;
                break;
            }
            *left -= 1;
            if !segment(name) {
                continue;
            }
            let path = format!("{prefix}{name}");
            if path.len() > 4096 {
                self.limited = true;
                continue;
            }
            match entry.file_type() {
                FileType::Directory if depth < MAX_DEPTH => {
                    if child(dir, name)
                        .and_then(|sub| self.list(&sub, &format!("{path}/"), depth + 1, left))
                        .is_err()
                    {
                        self.limited = true;
                    }
                }
                FileType::Directory => self.limited = true,
                FileType::RegularFile if path != self.files[0] => self.files.push(path),
                _ => {}
            }
        }
        Ok(())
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
    let mut result = Preview {
        content: read_text(&root, selected.as_deref().unwrap_or(&entry)).ok(),
        files: Vec::new(),
        limited: false,
    };
    if selected.is_none() {
        result.files.push(entry);
        let mut left = MAX_ENTRIES;
        result.list(&root, "", 1, &mut left)?;
        result.files[1..].sort_unstable();
    }
    serde_json::to_writer(io::stdout().lock(), &result)?;
    Ok(())
}

#[cfg(test)]
#[path = "tests/skill_preview.rs"]
mod tests;
