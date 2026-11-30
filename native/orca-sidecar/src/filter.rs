use crate::protocol::WatcherSubscribeOptions;
use regex::{Regex, RegexBuilder};
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

#[cfg(any(target_os = "windows", target_os = "macos"))]
const CASE_INSENSITIVE_PATHS: bool = true;
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
const CASE_INSENSITIVE_PATHS: bool = false;

pub struct WatchFilter {
    root: PathBuf,
    shallow: bool,
    ignore_names: HashSet<String>,
    ignore_paths: Vec<PathBuf>,
    ignore_regexes: Vec<Regex>,
    include_rel: HashSet<String>,
    shallow_subdirs: Vec<PathBuf>,
}

fn strip_windows_verbatim(path: PathBuf) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let text = path.to_string_lossy();
        if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{unc}"));
        }
        if let Some(stripped) = text.strip_prefix(r"\\?\") {
            return PathBuf::from(stripped);
        }
    }
    path
}

/// Canonicalizes `path` (or its deepest existing ancestor when `path` does not yet exist)
/// while stripping Windows' `\\?\` verbatim prefix so prefix comparisons match `notify` paths.
pub fn canonicalize_clean(path: &Path) -> PathBuf {
    if let Ok(canonical) = std::fs::canonicalize(path) {
        return strip_windows_verbatim(canonical);
    }
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cursor = path;
    while let Some(parent) = cursor.parent() {
        // Never resolve a bare filesystem root (e.g. `/` -> `D:\` on Windows) for nonexistent paths.
        if parent.parent().is_none() {
            break;
        }
        if let Some(name) = cursor.file_name() {
            tail.push(name.to_os_string());
        }
        if let Ok(canonical_parent) = std::fs::canonicalize(parent) {
            let mut result = strip_windows_verbatim(canonical_parent);
            for part in tail.into_iter().rev() {
                result.push(part);
            }
            return result;
        }
        cursor = parent;
    }
    strip_windows_verbatim(path.to_path_buf())
}

fn normalize_segment(seg: &str) -> String {
    if CASE_INSENSITIVE_PATHS {
        seg.to_lowercase()
    } else {
        seg.to_string()
    }
}

fn normalize_rel_key(rel: &Path) -> String {
    let raw = rel.to_string_lossy().replace('\\', "/");
    if CASE_INSENSITIVE_PATHS {
        raw.to_lowercase()
    } else {
        raw
    }
}

/// Strips `base` from `path` using case-insensitive component comparison on Windows/macOS.
pub fn strip_prefix_clean(path: &Path, base: &Path) -> Option<PathBuf> {
    if !CASE_INSENSITIVE_PATHS {
        return path.strip_prefix(base).ok().map(Path::to_path_buf);
    }
    let mut path_iter = path.components();
    for base_comp in base.components() {
        let path_comp = path_iter.next()?;
        if !components_equal(path_comp, base_comp) {
            return None;
        }
    }
    let mut rel = PathBuf::new();
    for rest in path_iter {
        rel.push(rest.as_os_str());
    }
    Some(rel)
}

pub fn paths_equal_clean(a: &Path, b: &Path) -> bool {
    if !CASE_INSENSITIVE_PATHS {
        return a == b;
    }
    let mut a_iter = a.components();
    let mut b_iter = b.components();
    loop {
        match (a_iter.next(), b_iter.next()) {
            (Some(ac), Some(bc)) => {
                if !components_equal(ac, bc) {
                    return false;
                }
            }
            (None, None) => return true,
            _ => return false,
        }
    }
}

fn components_equal(a: Component<'_>, b: Component<'_>) -> bool {
    if a == b {
        return true;
    }
    let a_str = a.as_os_str().to_string_lossy();
    let b_str = b.as_os_str().to_string_lossy();
    a_str.eq_ignore_ascii_case(&b_str) || a_str.to_lowercase() == b_str.to_lowercase()
}

fn starts_with_clean(path: &Path, prefix: &Path) -> bool {
    strip_prefix_clean(path, prefix).is_some()
}

impl WatchFilter {
    pub fn new(root: PathBuf, opts: &WatcherSubscribeOptions) -> Self {
        let canonical_root = canonicalize_clean(&root);
        let shallow = opts.mode.as_deref() == Some("shallow");
        let ignore_names = opts.ignore.iter().map(|s| normalize_segment(s)).collect();
        #[allow(unused_mut)]
        let mut ignore_paths: Vec<PathBuf> = opts
            .ignore_paths
            .iter()
            .map(|p| canonicalize_clean(Path::new(p)))
            .collect();

        // Mirror `withMacosProtectedWatchExclusions`: skip in shallow mode, canonicalize Library
        // directly, and only exclude protected paths when the watch root is a strict ancestor.
        #[cfg(target_os = "macos")]
        if !shallow {
            if let Ok(home) = std::env::var("HOME") {
                let library = canonicalize_clean(&PathBuf::from(home).join("Library"));
                for protected in [
                    library.clone(),
                    library.join("Containers"),
                    library.join("Group Containers"),
                ] {
                    if starts_with_clean(&protected, &canonical_root)
                        && !paths_equal_clean(&protected, &canonical_root)
                        && !ignore_paths.iter().any(|p| paths_equal_clean(p, &protected))
                    {
                        ignore_paths.push(protected);
                    }
                }
            }
        }

        let ignore_regexes = opts
            .ignore_globs
            .iter()
            .filter_map(|pattern| {
                RegexBuilder::new(pattern)
                    .case_insensitive(CASE_INSENSITIVE_PATHS)
                    .build()
                    .ok()
            })
            .collect();

        let mut include_rel = HashSet::new();
        let mut shallow_subdirs = Vec::new();
        let mut seen_subdirs: HashSet<String> = HashSet::new();
        for inc in &opts.include {
            let rel_path = PathBuf::from(inc);
            include_rel.insert(normalize_rel_key(&rel_path));
            if shallow {
                if let Some(parent) = rel_path.parent() {
                    if !parent.as_os_str().is_empty() {
                        let key = normalize_rel_key(parent);
                        if seen_subdirs.insert(key) {
                            shallow_subdirs.push(canonical_root.join(parent));
                        }
                    }
                }
            }
        }

        Self {
            root: canonical_root,
            shallow,
            ignore_names,
            ignore_paths,
            ignore_regexes,
            include_rel,
            shallow_subdirs,
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn is_shallow(&self) -> bool {
        self.shallow
    }

    /// Distinct parent directories to watch non-recursively in `shallow` mode (e.g. `.git` + `.git/logs`).
    pub fn shallow_watch_dirs(&self) -> Vec<PathBuf> {
        let mut dirs = Vec::with_capacity(1 + self.shallow_subdirs.len());
        dirs.push(self.root.clone());
        for sub in &self.shallow_subdirs {
            if sub.is_dir() {
                dirs.push(sub.clone());
            }
        }
        dirs
    }

    /// True if `path` is a nested parent directory referenced by `opts.include` (e.g. `.git/logs`).
    pub fn is_shallow_include_parent(&self, path: &Path) -> bool {
        self.shallow
            && self
                .shallow_subdirs
                .iter()
                .any(|sub| paths_equal_clean(sub, path))
    }

    /// Evaluate all ignore/include rules purely on path strings (never calling `stat()`).
    pub fn should_emit(&self, path: &Path) -> bool {
        if paths_equal_clean(path, &self.root) {
            return false;
        }
        if self.is_ignored(path) {
            return false;
        }
        if self.shallow {
            let Some(rel) = strip_prefix_clean(path, &self.root) else {
                return false;
            };
            if !self.include_rel.is_empty() {
                return self.include_rel.contains(&normalize_rel_key(&rel));
            }
            return rel.components().count() == 1;
        }
        true
    }

    pub fn is_ignored(&self, path: &Path) -> bool {
        for excluded in &self.ignore_paths {
            if starts_with_clean(path, excluded) {
                return true;
            }
        }
        let rel = strip_prefix_clean(path, &self.root).unwrap_or_else(|| path.to_path_buf());
        for component in rel.components() {
            if let Component::Normal(segment) = component {
                if let Some(name) = segment.to_str() {
                    if self.ignore_names.contains(&normalize_segment(name)) {
                        return true;
                    }
                }
            }
        }
        if !self.ignore_regexes.is_empty() {
            let rel_text = rel.to_string_lossy().replace('\\', "/");
            for re in &self.ignore_regexes {
                if re.is_match(&rel_text) {
                    return true;
                }
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_ignored_segments_paths_and_anchored_relative_regexes() {
        let root = PathBuf::from("/repo");
        let opts = WatcherSubscribeOptions {
            ignore: vec!["node_modules".into(), ".git".into()],
            ignore_paths: vec!["/repo/Library".into()],
            ignore_globs: vec![
                r"^(?:[^/]+/)*(?:__pycache__|\.turbo|\.gradle)(?:/.*)?$".into(),
                r"\.tmp$".into(),
            ],
            mode: Some("recursive".into()),
            include: vec![],
        };
        let filter = WatchFilter::new(root, &opts);
        assert!(!filter.should_emit(Path::new("/repo")));
        assert!(!filter.should_emit(Path::new("/repo/node_modules/a/index.js")));
        assert!(!filter.should_emit(Path::new("/repo/.git/HEAD")));
        assert!(!filter.should_emit(Path::new("/repo/Library/Preferences/foo")));
        assert!(!filter.should_emit(Path::new("/repo/src/__pycache__/mod.pyc")));
        assert!(!filter.should_emit(Path::new("/repo/.turbo/cache.json")));
        assert!(!filter.should_emit(Path::new("/repo/src/file.tmp")));
        assert!(filter.should_emit(Path::new("/repo/src/main.ts")));
    }

    #[test]
    fn anchored_regex_does_not_ignore_root_ancestor_components() {
        let root = PathBuf::from("/build/repo");
        let opts = WatcherSubscribeOptions {
            ignore: vec![],
            ignore_paths: vec![],
            ignore_globs: vec![r"^(?:[^/]+/)*(?:build|target)(?:/.*)?$".into()],
            mode: Some("recursive".into()),
            include: vec![],
        };
        let filter = WatchFilter::new(root, &opts);
        assert!(filter.should_emit(Path::new("/build/repo/src/main.rs")));
        assert!(!filter.should_emit(Path::new("/build/repo/target/debug/app")));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_tcc_excludes_only_strict_ancestors_not_inside_library() {
        let Ok(home) = std::env::var("HOME") else {
            return;
        };
        let home_canon = canonicalize_clean(Path::new(&home));
        let opts = WatcherSubscribeOptions {
            ignore: vec![],
            ignore_paths: vec![],
            ignore_globs: vec![],
            mode: Some("recursive".into()),
            include: vec![],
        };
        let home_filter = WatchFilter::new(home_canon.clone(), &opts);
        assert!(!home_filter.should_emit(&home_canon.join("Library/Containers/foo")));
        let scratch = home_canon.join("Library/Application Support/orca/scratch");
        let scratch_filter = WatchFilter::new(scratch.clone(), &opts);
        assert!(scratch_filter.should_emit(&scratch.join("index.ts")));
    }

    #[test]
    fn shallow_include_supports_nested_git_logs_head() {
        let root = PathBuf::from("/repo/.git");
        let opts = WatcherSubscribeOptions {
            ignore: vec![],
            ignore_paths: vec![],
            ignore_globs: vec![],
            mode: Some("shallow".into()),
            include: vec!["HEAD".into(), "index".into(), "logs/HEAD".into()],
        };
        let filter = WatchFilter::new(root, &opts);
        assert!(filter.should_emit(Path::new("/repo/.git/HEAD")));
        assert!(filter.should_emit(Path::new("/repo/.git/index")));
        assert!(filter.should_emit(Path::new("/repo/.git/logs/HEAD")));
        assert!(filter.is_shallow_include_parent(Path::new("/repo/.git/logs")));
        assert!(!filter.should_emit(Path::new("/repo/.git/FETCH_HEAD")));
        assert!(!filter.should_emit(Path::new("/repo/.git/refs/heads/main")));
    }
}
