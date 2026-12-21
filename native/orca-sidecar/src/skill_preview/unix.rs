use super::{io, File, Kind};
use rustix::fs::{open, openat, statat, AtFlags, Dir, FileType, Mode, OFlags};
use std::os::unix::fs::MetadataExt;

const DIRECTORY: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

pub(super) fn child(parent: &File, name: &str) -> io::Result<File> {
    if matches!(name, "" | "." | "..") || name.contains('/') {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(openat(parent, name, DIRECTORY, Mode::empty())?.into())
}

pub(super) fn pin_root(path: &str) -> io::Result<File> {
    let absolute = path.strip_prefix('/').ok_or(io::ErrorKind::InvalidInput)?;
    let root = File::from(open("/", DIRECTORY, Mode::empty())?);
    absolute
        .split('/')
        .try_fold(root, |dir, name| child(&dir, name))
}

pub(super) fn open_file(dir: &File, name: &str) -> io::Result<File> {
    let flags =
        OFlags::RDONLY | OFlags::NONBLOCK | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NOCTTY;
    let file = File::from(openat(dir, name, flags, Mode::empty())?);
    if file.metadata()?.nlink() != 1 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(file)
}

fn classify(dir: &File, name: &str, kind: FileType) -> Kind {
    let kind = if kind == FileType::Unknown {
        match statat(dir, name, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => FileType::from_raw_mode(stat.st_mode),
            Err(_) => return Kind::Unknown,
        }
    } else {
        kind
    };
    match kind {
        FileType::Directory => Kind::Directory,
        FileType::RegularFile => Kind::File,
        FileType::Unknown => Kind::Unknown,
        _ => Kind::Skip,
    }
}

pub(super) fn visit(dir: &File, mut emit: impl FnMut(&str, Kind) -> bool) -> io::Result<()> {
    for entry in Dir::read_from(dir)? {
        let entry = entry?;
        let keep_going = match entry.file_name().to_str() {
            Ok(name) => emit(name, classify(dir, name, entry.file_type())),
            Err(_) => emit("", Kind::Unknown),
        };
        if !keep_going {
            break;
        }
    }
    Ok(())
}

#[test]
fn root_names_and_unknown_types() -> io::Result<()> {
    let base = std::env::temp_dir()
        .canonicalize()?
        .join(format!("preview-{}:notes. ", std::process::id()));
    std::fs::create_dir(&base)?;
    let dir = pin_root(base.to_str().unwrap())?;
    std::fs::write(base.join("SKILL.md"), "sample")?;
    std::os::unix::fs::symlink("SKILL.md", base.join("alias"))?;
    assert!(matches!(
        classify(&dir, "SKILL.md", FileType::Unknown),
        Kind::File
    ));
    assert!(matches!(
        classify(&dir, "alias", FileType::Unknown),
        Kind::Skip
    ));
    std::fs::remove_dir_all(base)
}
