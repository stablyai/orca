use crate::protocol::WatcherSubscribeOptions;
use regex::Regex;
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

pub struct WatchFilter {
    root: PathBuf,
    shallow: bool,
    ignore_names: HashSet<String>,
    ignore_paths: Vec<PathBuf>,
    ignore_regexes: Vec<Regex>,
    include_rel: HashSet<PathBuf>,
}

/// Canonicalizes `path` while stripping Windows' `\\?\` verbatim prefix so prefix comparisons
/// match the normal `C:\...` paths emitted by `notify`'s ReadDirectoryChangesW backend.
pub fn canonicalize_clean(path: &Path) -> PathBuf {
    let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    #[cfg(target_os = "windows")]
    {
        let text = canonical.to_string_lossy();
        if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{unc}"));
        }
        if let Some(stripped) = text.strip_prefix(r"\\?\") {
            return PathBuf::from(stripped);
        }
    }
    canonical
}

impl WatchFilter {
    pub fn new(root: PathBuf, opts: &WatcherSubscribeOptions) -> Self {
        let canonical_root = canonicalize_clean(&root);
        let shallow = opts.mode.as_deref() == Some("shallow");
        let ignore_names = opts.ignore.iter().cloned().collect();
        #[allow(unused_mut)]
        let mut ignore_paths: Vec<PathBuf> = opts
            .ignore_paths
            .iter()
            .map(|p| canonicalize_clean(Path::new(p)))
            .collect();

        // Mirror `withMacosProtectedWatchExclusions` child-side: only exclude protected paths
        // when the watch root is a strict ancestor of them (never when watching inside ~/Library,
        // such as scratch/floating workspaces under ~/Library/Application Support/orca).
        #[cfg(target_os = "macos")]
        if let Ok(home) = std::env::var("HOME") {
            let home_path = PathBuf::from(home);
            let canonical_home = std::fs::canonicalize(&home_path).unwrap_or(home_path);
            let library = canonical_home.join("Library");
            for protected in [
                library.clone(),
                library.join("Containers"),
                library.join("Group Containers"),
            ] {
                if protected.starts_with(&canonical_root)
                    && protected != canonical_root
                    && !ignore_paths.contains(&protected)
                {
                    ignore_paths.push(protected);
                }
            }
        }

        let ignore_regexes = opts
            .ignore_globs
            .iter()
            .filter_map(|pattern| Regex::new(pattern).ok())
            .collect();
        let include_rel = opts.include.iter().map(PathBuf::from).collect();
        Self {
            root: canonical_root,
            shallow,
            ignore_names,
            ignore_paths,
            ignore_regexes,
            include_rel,
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn is_shallow(&self) -> bool {
        self.shallow
    }

    /// Evaluate all ignore/include rules purely on path strings (never calling `stat()`).
    pub fn should_emit(&self, path: &Path) -> bool {
        if self.is_ignored(path) {
            return false;
        }
        if self.shallow {
            let Ok(rel) = path.strip_prefix(&self.root) else {
                return false;
            };
            if !self.include_rel.is_empty() {
                return self.include_rel.contains(rel);
            }
            return rel.components().count() == 1;
        }
        true
    }

    pub fn is_ignored(&self, path: &Path) -> bool {
        for excluded in &self.ignore_paths {
            if path.starts_with(excluded) {
                return true;
            }
        }
        let rel = path.strip_prefix(&self.root).unwrap_or(path);
        for component in rel.components() {
            if let Component::Normal(segment) = component {
                if let Some(name) = segment.to_str() {
                    if self.ignore_names.contains(name) {
                        return true;
                    }
                }
            }
        }
        if !self.ignore_regexes.is_empty() {
            // `buildNestedDirectoryRegex` sends anchored watch-root-relative regexes; never match
            // against absolute paths or ancestors outside the watch root (e.g. C:\build\repo) get ignored.
            #[cfg(target_os = "windows")]
            let rel_text = rel.to_string_lossy().replace('\\', "/");
            #[cfg(not(target_os = "windows"))]
            let rel_text = rel.to_string_lossy();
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
            // Exact anchored relative-path regex shape produced by Orca's buildNestedDirectoryRegex
            ignore_globs: vec![
                r"^(?:[^/]+/)*(?:__pycache__|\.turbo|\.gradle)(?:/.*)?$".into(),
                r"\.tmp$".into(),
            ],
            mode: Some("recursive".into()),
            include: vec![],
        };
        let filter = WatchFilter::new(root, &opts);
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
        let home_canon = std::fs::canonicalize(&home).unwrap_or_else(|_| PathBuf::from(&home));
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
    fn shallow_include_matches_only_listed_files() {
        let root = PathBuf::from("/repo/.git");
        let opts = WatcherSubscribeOptions {
            ignore: vec![],
            ignore_paths: vec![],
            ignore_globs: vec![],
            mode: Some("shallow".into()),
            include: vec!["HEAD".into(), "index".into()],
        };
        let filter = WatchFilter::new(root, &opts);
        assert!(filter.should_emit(Path::new("/repo/.git/HEAD")));
        assert!(filter.should_emit(Path::new("/repo/.git/index")));
        assert!(!filter.should_emit(Path::new("/repo/.git/FETCH_HEAD")));
        assert!(!filter.should_emit(Path::new("/repo/.git/refs/heads/main")));
    }
}
