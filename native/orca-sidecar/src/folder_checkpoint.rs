//! A small non-Git folder baseline. Each leaf operation uses one name in a verified process cwd.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::ffi::CString;
use std::fs::{self, File, Metadata, OpenOptions, Permissions};
use std::io::{self, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{fchown, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};

const MAX_BYTES: usize = 1024 * 1024;
const MAX_ENTRIES: usize = 256;
type Identity = (u64, u64);
type Result<T> = io::Result<T>;

#[derive(Serialize, Deserialize, PartialEq, Eq)]
struct Leaf {
    bytes: Vec<u8>,
    mode: u32,
    gid: u32,
}

#[derive(Default, Serialize, Deserialize, PartialEq, Eq)]
struct Snapshot {
    dirs: BTreeMap<PathBuf, Identity>,
    files: BTreeMap<PathBuf, Leaf>,
}

fn refused() -> io::Error {
    io::Error::other("folder changed or exceeds checkpoint coverage")
}

fn identity(info: &Metadata) -> Identity {
    (info.dev(), info.ino())
}

fn enter(root: &Path, rel: &Path, expected: Identity) -> Result<()> {
    env::set_current_dir(root.join(rel))?;
    if identity(&fs::metadata(".")?) != expected || env::current_dir()? != root.join(rel) {
        return Err(refused());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn plain_metadata(file: &File, info: &Metadata) -> bool {
    use std::ffi::c_void;
    use std::os::macos::fs::MetadataExt as MacMetadataExt;
    extern "C" {
        fn acl_get_fd(fd: libc::c_int) -> *mut c_void;
        fn acl_free(acl: *mut c_void) -> libc::c_int;
    }
    let mut names = [0u8; 64];
    // SAFETY: fd stays open, names is writable, and acl_get_fd returns an owned ACL or null.
    unsafe {
        let acl = acl_get_fd(file.as_raw_fd());
        if !acl.is_null() {
            acl_free(acl);
            return false;
        }
        if io::Error::last_os_error().raw_os_error() != Some(libc::ENOENT) {
            return false;
        }
        let count = libc::flistxattr(file.as_raw_fd(), names.as_mut_ptr().cast(), names.len(), 0);
        info.st_flags() == 0
            && (count == 0 || count > 0 && &names[..count as usize] == b"com.apple.provenance\0")
    }
}

#[cfg(target_os = "linux")]
fn plain_metadata(file: &File, _: &Metadata) -> bool {
    // SAFETY: with size zero flistxattr returns the required size without writing through the pointer.
    unsafe { libc::flistxattr(file.as_raw_fd(), std::ptr::null_mut(), 0) == 0 }
}

fn admitted_name(name: &std::ffi::OsStr) -> bool {
    name.to_str()
        .is_some_and(|s| !s.eq_ignore_ascii_case(".git") && !s.eq_ignore_ascii_case(".gitignore"))
}

fn move_exclusive(from: &Path, to: &Path) -> Result<()> {
    let source = CString::new(from.as_os_str().as_bytes())?;
    let target = CString::new(to.as_os_str().as_bytes())?;
    // SAFETY: both paths are live NUL-terminated strings. Neither rename follows the final leaf.
    let result = unsafe {
        #[cfg(target_os = "linux")]
        {
            libc::renameat2(
                libc::AT_FDCWD,
                source.as_ptr(),
                libc::AT_FDCWD,
                target.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        }
        #[cfg(target_os = "macos")]
        {
            libc::renamex_np(source.as_ptr(), target.as_ptr(), libc::RENAME_EXCL)
        }
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

fn read_leaf(name: &Path, limit: usize) -> Result<Leaf> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(name)?;
    let info = file.metadata()?;
    if !info.is_file()
        || info.nlink() != 1
        || !plain_metadata(&file, &info)
        // SAFETY: geteuid has no preconditions.
        || info.uid() != unsafe { libc::geteuid() }
        || info.mode() & 0o7000 != 0
        || info.len() > limit as u64
    {
        return Err(refused());
    }
    let mut bytes = Vec::new();
    (&file).take(limit as u64 + 1).read_to_end(&mut bytes)?;
    let after = file.metadata()?;
    if bytes.len() as u64 != info.len()
        || (info.ctime(), info.ctime_nsec()) != (after.ctime(), after.ctime_nsec())
    {
        return Err(refused());
    }
    Ok(Leaf {
        bytes,
        mode: info.mode() & 0o777,
        gid: info.gid(),
    })
}

fn scan(root: &Path, root_id: Identity) -> Result<Snapshot> {
    let mut snapshot = Snapshot::default();
    let mut pending = vec![(PathBuf::new(), root_id)];
    let mut bytes_left = MAX_BYTES;
    let mut seen = 0;
    while let Some((dir, id)) = pending.pop() {
        enter(root, &dir, id)?;
        snapshot.dirs.insert(dir.clone(), id);
        let before = fs::metadata(".")?;
        if ["HEAD", "objects", "refs"]
            .iter()
            .all(|name| fs::symlink_metadata(name).is_ok())
        {
            return Err(refused());
        }
        for entry in fs::read_dir(".")? {
            seen += 1;
            let name = PathBuf::from(entry?.file_name());
            if seen > MAX_ENTRIES || !admitted_name(name.as_os_str()) {
                return Err(refused());
            }
            let info = fs::symlink_metadata(&name)?;
            if info.dev() != root_id.0 {
                return Err(refused());
            }
            let rel = dir.join(&name);
            if info.is_dir() {
                pending.push((rel, identity(&info)));
            } else {
                if !info.is_file() {
                    return Err(refused());
                }
                let leaf = read_leaf(&name, bytes_left)?;
                bytes_left -= leaf.bytes.len();
                snapshot.files.insert(rel, leaf);
            }
        }
        let after = fs::metadata(".")?;
        if (before.ctime(), before.ctime_nsec()) != (after.ctime(), after.ctime_nsec()) {
            return Err(refused());
        }
    }
    Ok(snapshot)
}

struct Change<'a> {
    parent: &'a Path,
    parent_id: Identity,
    name: &'a Path,
    original: Option<&'a Leaf>,
    desired: Option<&'a Leaf>,
    backup: PathBuf,
    staged: PathBuf,
    moved: bool,
    installed: Option<Identity>,
}

impl Change<'_> {
    fn apply(&mut self, root: &Path) -> Result<()> {
        enter(root, self.parent, self.parent_id)?;
        if let Some(original) = self.original {
            if read_leaf(self.name, MAX_BYTES)? != *original {
                return Err(refused());
            }
            move_exclusive(self.name, &self.backup)?;
            self.moved = true;
            if read_leaf(&self.backup, MAX_BYTES)? != *original {
                return Err(refused());
            }
        }
        if self.desired.is_some() {
            let staged_id = identity(&fs::metadata(&self.staged)?);
            move_exclusive(&self.staged, self.name)?;
            self.installed = Some(staged_id);
        }
        Ok(())
    }

    fn verify(&self, root: &Path) -> Result<()> {
        enter(root, self.parent, self.parent_id)?;
        if let Some(desired) = self.desired {
            if Some(identity(&fs::symlink_metadata(self.name)?)) != self.installed
                || read_leaf(self.name, MAX_BYTES)? != *desired
            {
                return Err(refused());
            }
        } else if !matches!(fs::symlink_metadata(self.name), Err(e) if e.kind() == io::ErrorKind::NotFound)
        {
            return Err(refused());
        }
        if let Some(original) = self.original {
            if read_leaf(&self.backup, MAX_BYTES)? != *original {
                return Err(refused());
            }
        }
        Ok(())
    }

    fn undo(&self, root: &Path) -> Result<()> {
        if self.installed.is_none() && !self.moved {
            return Ok(());
        }
        enter(root, self.parent, self.parent_id)?;
        if let Some(placed) = self.installed {
            // Inspect the displaced object after rename so a concurrent save can always be returned.
            move_exclusive(self.name, &self.staged)?;
            let info = fs::symlink_metadata(&self.staged)?;
            if identity(&info) != placed
                || read_leaf(&self.staged, MAX_BYTES).ok().as_ref() != self.desired
            {
                move_exclusive(&self.staged, self.name)?;
                return Err(refused());
            }
        }
        if self.moved {
            move_exclusive(&self.backup, self.name)?;
        }
        Ok(())
    }
}

fn restore(root: &Path, desired: &Snapshot, live: &Snapshot, scratch: &Path) -> Result<()> {
    let names: BTreeSet<_> = desired.files.keys().chain(live.files.keys()).collect();
    let mut changes = Vec::new();
    for rel in names {
        let original = live.files.get(rel);
        let target = desired.files.get(rel);
        if original == target {
            continue;
        }
        let parent = rel.parent().ok_or_else(refused)?;
        let n = changes.len();
        let staged = scratch.join(format!("new-{n}"));
        if let Some(leaf) = target {
            let mut output = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&staged)?;
            output.write_all(&leaf.bytes)?;
            if output.metadata()?.gid() != leaf.gid {
                fchown(&output, None, Some(leaf.gid))?;
            }
            output.set_permissions(Permissions::from_mode(leaf.mode & 0o777))?;
            if !plain_metadata(&output, &output.metadata()?) {
                return Err(refused());
            }
        }
        changes.push(Change {
            parent,
            parent_id: *live.dirs.get(parent).ok_or_else(refused)?,
            name: Path::new(rel.file_name().ok_or_else(refused)?),
            desired: target,
            original,
            staged,
            backup: scratch.join(format!("old-{n}")),
            moved: false,
            installed: None,
        });
    }
    // A surviving transaction directory must identify every backup after host loss or conflicting saves.
    let index: Vec<_> = changes.iter().map(|c| c.parent.join(c.name)).collect();
    serde_json::to_writer(
        File::create_new(scratch.join("paths.json"))?,
        &(root, &index),
    )?;
    let applied = changes
        .iter_mut()
        .try_for_each(|change| change.apply(root))
        .and_then(|_| changes.iter().try_for_each(|change| change.verify(root)));
    if applied.is_err() {
        let mut complete = true;
        for change in changes.iter().rev() {
            if change.undo(root).is_err() {
                complete = false;
            }
        }
        println!("{}", if complete { "refused" } else { "incomplete" });
    } else {
        println!("restored");
    }
    Ok(())
}

pub fn run() -> Result<()> {
    let args: Vec<_> = env::args().skip(2).collect();
    let [action, admitted_root, dev, ino, rest @ ..] = args.as_slice() else {
        return Err(refused());
    };
    let root = Path::new(admitted_root);
    if !root.is_absolute() || env::current_dir()? != root {
        return Err(refused());
    }
    let id = (
        dev.parse().map_err(|_| refused())?,
        ino.parse().map_err(|_| refused())?,
    );
    let live = scan(root, id)?;
    if action == "capture" {
        return Ok(serde_json::to_writer(io::stdout().lock(), &live)?);
    }
    let desired: Snapshot = serde_json::from_reader(io::stdin().lock().take(5 * 1024 * 1024))?;
    if desired
        .dirs
        .iter()
        .any(|(dir, id)| live.dirs.get(dir) != Some(id))
        || !desired.dirs.contains_key(Path::new(""))
        || desired.dirs.len() + desired.files.len() > MAX_ENTRIES + 1
        || desired.files.iter().any(|(path, file)| {
            path.as_os_str().is_empty()
                || path
                    .components()
                    .any(|part| !matches!(part, Component::Normal(name) if admitted_name(name)))
                || !path
                    .parent()
                    .is_some_and(|dir| desired.dirs.contains_key(dir))
                || live.dirs.contains_key(path)
                || file.mode & !0o777 != 0
        })
        || desired
            .files
            .values()
            .map(|file| file.bytes.len())
            .sum::<usize>()
            > MAX_BYTES
    {
        return Err(refused());
    }
    if action == "check" {
        return Ok(());
    }
    let [backup_dir] = rest else {
        return Err(refused());
    };
    let scratch = Path::new(backup_dir).canonicalize()?;
    if action != "restore"
        || scratch.starts_with(root)
        || fs::metadata(&scratch)?.dev() != id.0
        || fs::read_dir(&scratch)?.next().is_some()
    {
        return Err(refused());
    }
    restore(root, &desired, &live, &scratch)
}
