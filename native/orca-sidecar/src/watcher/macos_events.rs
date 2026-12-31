use super::BatchItem;
use crate::filter::{paths_equal_clean, WatchFilter};
use crate::macos_path_cache::MacosPathCache;
use crate::protocol::WatcherEvent;
use notify::event::{ModifyKind, RenameMode};
use notify::EventKind;
use std::io;
use std::path::Path;
use std::sync::Mutex;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PathProbe {
    /// Path exists; `is_real_dir` uses lstat (no-follow), `public_is_dir` uses stat ONLY when requested.
    Exists {
        is_real_dir: bool,
        public_is_dir: bool,
        identity: Option<(u64, u64)>,
    },
    NotFound,
    /// PermissionDenied or transient I/O error: never invent a false deletion event.
    Error,
    /// Regular file whose stat matches the last one seen (an xattr echo). Whole-second mtimes
    /// (`mtime_nsec == 0`) never match, so coarse-timestamp filesystems always deliver.
    Unchanged,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct FileVersion {
    identity: (u64, u64),
    size: u64,
    mtime: (i64, i64),
    mode: u32,
    owner: (u32, u32),
}

pub(super) fn probe_path_fs(
    path: &Path,
    include_dir_meta: bool,
    kind: &EventKind,
    versions: &mut MacosPathCache<FileVersion>,
) -> PathProbe {
    use std::os::unix::fs::MetadataExt;
    match std::fs::symlink_metadata(path) {
        Ok(lmeta) => {
            let is_real_dir = lmeta.is_dir();
            let public_is_dir = if include_dir_meta && lmeta.file_type().is_symlink() {
                std::fs::metadata(path).is_ok_and(|m| m.is_dir())
            } else {
                is_real_dir
            };
            let identity = (lmeta.dev(), lmeta.ino());
            let structural = matches!(
                kind,
                EventKind::Modify(ModifyKind::Name(_)) | EventKind::Remove(_)
            );
            // `RenameMode::From` is only synthesized for `ROOT_CHANGED` on macOS FSEvents.
            let is_root_change = matches!(
                kind,
                EventKind::Modify(ModifyKind::Name(RenameMode::From))
            );
            if lmeta.is_file() {
                let version = FileVersion {
                    identity,
                    size: lmeta.len(),
                    mtime: (lmeta.mtime(), lmeta.mtime_nsec()),
                    mode: lmeta.mode(),
                    owner: (lmeta.uid(), lmeta.gid()),
                };
                let previous = versions.insert(&path.to_string_lossy(), version);
                // FSEvents repeats create/data/rename/remove flags on later xattr writes; ctime alone is not an edit.
                // Real deletes hit NotFound below; real renames and atomic replacements change path or inode/version.
                if !is_root_change && version.mtime.1 != 0 && previous == Some(version) {
                    return PathProbe::Unchanged;
                }
            } else if structural {
                versions.remove(&path.to_string_lossy());
            }
            PathProbe::Exists {
                is_real_dir,
                public_is_dir,
                identity: Some(identity),
            }
        }
        Err(err) => {
            versions.remove(&path.to_string_lossy());
            if err.kind() == io::ErrorKind::NotFound {
                PathProbe::NotFound
            } else {
                PathProbe::Error
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn process_non_linux_event_path<P, E>(
    event_kind: &EventKind,
    path: &Path,
    path_index: usize,
    path_count: usize,
    filter: &WatchFilter,
    root: &Path,
    root_identity: &Mutex<Option<(u64, u64)>>,
    include_dir_meta: bool,
    probe: &mut P,
    emit: &mut E,
) -> bool
where
    P: FnMut(&Path) -> PathProbe,
    E: FnMut(BatchItem),
{
    if paths_equal_clean(path, root) {
        let Some(kind) = normalize_event_kind_no_stat(event_kind, path_index, path_count) else {
            return false;
        };
        match probe(path) {
            PathProbe::Unchanged => return false,
            PathProbe::NotFound => {
                emit(BatchItem::RootDeleted);
                return true;
            }
            PathProbe::Exists {
                is_real_dir,
                identity,
                ..
            } => {
                if !is_real_dir {
                    // Watched directory was replaced by a regular file or symlink.
                    emit(BatchItem::RootDeleted);
                    return true;
                }
                if let Ok(mut slot) = root_identity.lock() {
                    if slot.is_some() && identity != *slot {
                        // Adopt the replacement directory's identity and emit ONE overflow
                        // so subsequent ordinary events on the replacement do not spam overflows.
                        *slot = identity;
                        emit(BatchItem::Overflow);
                        return false;
                    }
                }
                if matches!(kind, "create" | "rename" | "delete") {
                    emit(BatchItem::Overflow);
                }
                return false;
            }
            PathProbe::Error => {
                emit(BatchItem::Overflow);
                return false;
            }
        }
    }

    // Apply exclusions purely on path strings before any lstat/filesystem probe.
    let should_emit = filter.should_emit(path);
    let is_shallow_parent = filter.is_shallow_include_parent(path);
    if !should_emit && !is_shallow_parent {
        return false;
    }

    let Some(mut kind) = normalize_event_kind_no_stat(event_kind, path_index, path_count) else {
        return false;
    };

    let (is_real_dir_now, pub_is_dir_now) = match probe(path) {
        PathProbe::Unchanged => return false,
        PathProbe::NotFound => {
            kind = "delete";
            (false, false)
        }
        PathProbe::Error => {
            // PermissionDenied or transient I/O error: never fabricate a false delete.
            emit(BatchItem::Overflow);
            return false;
        }
        PathProbe::Exists {
            is_real_dir,
            public_is_dir,
            ..
        } => {
            if kind == "delete" {
                kind = "update";
            } else if kind == "rename" {
                kind = "create";
            }
            (is_real_dir, public_is_dir)
        }
    };

    if is_shallow_parent {
        if kind == "delete" {
            for inc in filter.configured_included_files_under(path) {
                emit(BatchItem::Event(WatcherEvent {
                    kind: "delete",
                    path: inc.to_string_lossy().into_owned(),
                    is_directory: None,
                }));
            }
        } else if kind == "create" && is_real_dir_now {
            // Synthesize allowed includes already inside a populated moved-in shallow parent.
            for existing in filter.existing_included_files_under(path) {
                emit(BatchItem::Event(WatcherEvent {
                    kind: "create",
                    path: existing.to_string_lossy().into_owned(),
                    is_directory: if include_dir_meta { Some(false) } else { None },
                }));
            }
        }
    }
    if !should_emit {
        return false;
    }
    if kind == "create" && !filter.is_shallow() && is_real_dir_now {
        emit(BatchItem::CrawlNewDir(path.to_path_buf()));
    }
    let is_directory = if include_dir_meta && kind != "delete" {
        Some(pub_is_dir_now)
    } else {
        None
    };
    emit(BatchItem::Event(WatcherEvent {
        kind,
        path: path.to_string_lossy().into_owned(),
        is_directory,
    }));
    false
}

fn normalize_event_kind_no_stat(
    kind: &EventKind,
    path_index: usize,
    path_count: usize,
) -> Option<&'static str> {
    match kind {
        EventKind::Create(_) => Some("create"),
        EventKind::Remove(_) => Some("delete"),
        EventKind::Modify(ModifyKind::Name(RenameMode::From)) => Some("delete"),
        EventKind::Modify(ModifyKind::Name(RenameMode::To)) => Some("create"),
        EventKind::Modify(ModifyKind::Name(RenameMode::Both)) if path_count == 2 => {
            if path_index == 0 {
                Some("delete")
            } else {
                Some("create")
            }
        }
        EventKind::Modify(ModifyKind::Name(_)) => Some("rename"),
        // Pure xattr and FinderInfo changes never modify content, permissions, or ownership.
        EventKind::Modify(ModifyKind::Metadata(
            notify::event::MetadataKind::Extended | notify::event::MetadataKind::Other,
        )) => None,
        EventKind::Modify(_) => Some("update"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::WatcherSubscribeOptions;
    use notify::event::{CreateKind, DataChange, RemoveKind};
    use std::path::PathBuf;
    use std::time::Duration;

    fn probe_exists(is_dir: bool) -> PathProbe {
        PathProbe::Exists {
            is_real_dir: is_dir,
            public_is_dir: is_dir,
            identity: Some((1, 1)),
        }
    }

    #[test]
    fn xattr_echoes_do_not_hide_real_file_changes() {
        use std::fs::{self, File, FileTimes, Permissions};
        use std::os::unix::fs::PermissionsExt;
        use std::process::Command;
        use std::time::{SystemTime, UNIX_EPOCH};

        let root = std::env::temp_dir().join(format!(
            "orca-xattr-version-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let path = root.join("note.md");
        let set_mtime = |path: &Path, mtime: SystemTime| {
            File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_times(FileTimes::new().set_modified(mtime))
                .unwrap();
        };
        fs::write(&path, "before").unwrap();
        set_mtime(
            &path,
            UNIX_EPOCH + Duration::new(1_700_000_000, 123_456_789),
        );
        let mut versions = MacosPathCache::new(4);
        let data = EventKind::Modify(ModifyKind::Data(DataChange::Content));
        assert!(matches!(
            probe_path_fs(&path, false, &data, &mut versions),
            PathProbe::Exists { .. }
        ));
        let before = fs::metadata(&path).unwrap().modified().unwrap();
        assert!(Command::new("/usr/bin/xattr")
            .args(["-w", "com.orca.watcher-test", "synced"])
            .arg(&path)
            .status()
            .unwrap()
            .success());
        assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), before);
        assert_eq!(fs::read_to_string(&path).unwrap(), "before");
        for kind in [
            EventKind::Modify(ModifyKind::Metadata(notify::event::MetadataKind::Extended)),
            EventKind::Modify(ModifyKind::Metadata(notify::event::MetadataKind::Any)),
            EventKind::Modify(ModifyKind::Name(RenameMode::Any)),
            EventKind::Remove(notify::event::RemoveKind::File),
            data,
            EventKind::Create(CreateKind::File),
        ] {
            assert_eq!(
                probe_path_fs(&path, false, &kind, &mut versions),
                PathProbe::Unchanged
            );
        }
        assert_eq!(
            normalize_event_kind_no_stat(
                &EventKind::Modify(ModifyKind::Metadata(notify::event::MetadataKind::Extended)),
                0,
                1,
            ),
            None
        );
        assert_eq!(
            normalize_event_kind_no_stat(
                &EventKind::Modify(ModifyKind::Metadata(notify::event::MetadataKind::Other)),
                0,
                1,
            ),
            None
        );
        fs::write(&path, "edited").unwrap();
        assert!(matches!(
            probe_path_fs(&path, false, &data, &mut versions),
            PathProbe::Exists { .. }
        ));
        fs::set_permissions(&path, Permissions::from_mode(0o700)).unwrap();
        assert!(matches!(
            probe_path_fs(&path, false, &data, &mut versions),
            PathProbe::Exists { .. }
        ));
        // Real rename away + back delivers both sides even with unchanged metadata.
        let rename = EventKind::Modify(ModifyKind::Name(RenameMode::Any));
        let moved = root.join("moved.md");
        fs::rename(&path, &moved).unwrap();
        assert_eq!(
            probe_path_fs(&path, false, &rename, &mut versions),
            PathProbe::NotFound
        );
        assert!(matches!(
            probe_path_fs(&moved, false, &rename, &mut versions),
            PathProbe::Exists { .. }
        ));
        fs::rename(&moved, &path).unwrap();
        assert!(matches!(
            probe_path_fs(&path, false, &rename, &mut versions),
            PathProbe::Exists { .. }
        ));
        // Sticky ItemRenamed echo after xattr on the renamed file is suppressed.
        assert_eq!(
            probe_path_fs(&path, false, &rename, &mut versions),
            PathProbe::Unchanged
        );
        let previous = fs::metadata(&path).unwrap();
        let replacement = root.join("replacement.md");
        fs::write(&replacement, "atomic").unwrap();
        set_mtime(&replacement, previous.modified().unwrap());
        fs::set_permissions(&replacement, previous.permissions()).unwrap();
        fs::rename(&replacement, &path).unwrap();
        assert!(matches!(
            probe_path_fs(&path, false, &rename, &mut versions),
            PathProbe::Exists { .. }
        ));
        assert_eq!(
            probe_path_fs(&path, false, &rename, &mut versions),
            PathProbe::Unchanged
        );
        set_mtime(&path, UNIX_EPOCH + Duration::from_secs(1_700_000_000));
        assert!(matches!(
            probe_path_fs(&path, false, &data, &mut versions),
            PathProbe::Exists { .. }
        ));
        assert!(matches!(
            probe_path_fs(&path, false, &data, &mut versions),
            PathProbe::Exists { .. }
        ));
        fs::remove_file(&path).unwrap();
        assert_eq!(
            probe_path_fs(&path, false, &data, &mut versions),
            PathProbe::NotFound
        );
        fs::remove_dir(&root).unwrap();
    }

    #[test]
    fn excluded_paths_are_never_probed_before_filtering() {
        let root = PathBuf::from("/repo");
        let opts = WatcherSubscribeOptions {
            ignore: vec!["node_modules".into()],
            ignore_paths: vec!["/repo/Excluded".into()],
            ignore_globs: vec![r".*\.tmp$".into()],
            mode: Some("recursive".into()),
            ..Default::default()
        };
        let filter = WatchFilter::new(root.clone(), &opts).unwrap();
        let canonical_root = filter.root().to_path_buf();
        let root_id = Mutex::new(Some((1, 1)));

        let excluded_paths = [
            canonical_root.join("node_modules/pkg/index.js"),
            canonical_root.join("Excluded/secret.txt"),
            canonical_root.join("src/temp.tmp"),
        ];
        let event_kinds = [
            EventKind::Create(CreateKind::File),
            EventKind::Modify(ModifyKind::Data(DataChange::Content)),
            EventKind::Modify(ModifyKind::Name(RenameMode::Any)),
            EventKind::Remove(RemoveKind::File),
        ];

        let mut probed: Vec<PathBuf> = Vec::new();
        let mut emitted: Vec<BatchItem> = Vec::new();
        for path in &excluded_paths {
            for kind in &event_kinds {
                let root_deleted = process_non_linux_event_path(
                    kind,
                    path,
                    0,
                    1,
                    &filter,
                    &canonical_root,
                    &root_id,
                    true,
                    &mut |p| {
                        probed.push(p.to_path_buf());
                        probe_exists(false)
                    },
                    &mut |item| emitted.push(item),
                );
                assert!(!root_deleted);
            }
        }
        assert!(
            probed.is_empty(),
            "excluded paths must never be probed: {probed:?}"
        );
        assert!(emitted.is_empty());

        // Allowed path is probed and emitted normally.
        let allowed = canonical_root.join("src/main.rs");
        let root_deleted = process_non_linux_event_path(
            &EventKind::Create(CreateKind::File),
            &allowed,
            0,
            1,
            &filter,
            &canonical_root,
            &root_id,
            true,
            &mut |p| {
                probed.push(p.to_path_buf());
                probe_exists(false)
            },
            &mut |item| emitted.push(item),
        );
        assert!(!root_deleted);
        assert_eq!(probed, vec![allowed]);
        assert_eq!(emitted.len(), 1);
    }

    #[test]
    fn macos_tcc_protected_library_paths_are_never_probed() {
        let Ok(home) = std::env::var("HOME") else {
            return;
        };
        let opts = WatcherSubscribeOptions {
            mode: Some("recursive".into()),
            ..Default::default()
        };
        let filter = WatchFilter::new(PathBuf::from(&home), &opts).unwrap();
        let canonical_home = filter.root().to_path_buf();
        let protected = canonical_home.join("Library/Containers/com.apple.mail/Data");
        let root_id = Mutex::new(Some((1, 1)));

        let mut probed = false;
        let mut emitted = false;
        let root_deleted = process_non_linux_event_path(
            &EventKind::Modify(ModifyKind::Name(RenameMode::Any)),
            &protected,
            0,
            1,
            &filter,
            &canonical_home,
            &root_id,
            true,
            &mut |_| {
                probed = true;
                probe_exists(true)
            },
            &mut |_| emitted = true,
        );
        assert!(!root_deleted);
        assert!(!probed, "TCC-protected path must not be lstat-probed");
        assert!(!emitted);
    }

    #[test]
    fn shallow_non_included_paths_are_not_probed_while_include_parents_are() {
        let root = PathBuf::from("/repo/.git");
        let opts = WatcherSubscribeOptions {
            mode: Some("shallow".into()),
            include: vec!["HEAD".into(), "logs/HEAD".into()],
            ..Default::default()
        };
        let filter = WatchFilter::new(root, &opts).unwrap();
        let canonical_root = filter.root().to_path_buf();
        let root_id = Mutex::new(Some((1, 1)));

        let mut probed: Vec<PathBuf> = Vec::new();
        let mut emitted: Vec<BatchItem> = Vec::new();

        // Non-included shallow path must not be probed.
        process_non_linux_event_path(
            &EventKind::Create(CreateKind::File),
            &canonical_root.join("objects/pack/foo"),
            0,
            1,
            &filter,
            &canonical_root,
            &root_id,
            false,
            &mut |p| {
                probed.push(p.to_path_buf());
                probe_exists(false)
            },
            &mut |item| emitted.push(item),
        );
        assert!(probed.is_empty());
        assert!(emitted.is_empty());

        let logs_dir = canonical_root.join("logs");
        process_non_linux_event_path(
            &EventKind::Create(CreateKind::Folder),
            &logs_dir,
            0,
            1,
            &filter,
            &canonical_root,
            &root_id,
            false,
            &mut |p| {
                probed.push(p.to_path_buf());
                probe_exists(true)
            },
            &mut |item| emitted.push(item),
        );
        assert_eq!(probed, vec![logs_dir]);
        assert!(emitted.is_empty());
    }
}
