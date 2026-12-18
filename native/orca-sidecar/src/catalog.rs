use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Deserialize)]
struct Catalog {
    repo: String,
    paths: Vec<String>,
    imports: Vec<String>,
    sources: Vec<String>,
}

// Restrict the index to paths where Git's dedupe and runtime comparison keys agree.
fn key(path: String) -> Option<String> {
    if path.len() > 512 || !path.is_ascii() || path.contains('\0') {
        return None;
    }
    let (path, offset) = if path.starts_with('/') {
        if cfg!(target_os = "macos")
            && (path == "/private/tmp" || path.starts_with("/private/tmp/"))
        {
            return None;
        }
        (path, 1)
    } else if matches!(path.as_bytes(), [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic())
    {
        (path.replace('\\', "/").to_ascii_lowercase(), 3)
    } else {
        return None;
    };
    if path[offset..]
        .split('/')
        .any(|part| matches!(part, "" | "." | ".."))
    {
        return None;
    }
    Some(path)
}

pub fn list(input: Value) -> Option<Value> {
    let catalog: Catalog = serde_json::from_value(input).ok()?;
    if catalog.paths.len() > 64 || catalog.imports.len() > 128 || catalog.sources.len() > 16 {
        return None;
    }
    if catalog.sources.iter().any(|source| {
        !source.is_ascii()
            || source.bytes().any(|b| b.is_ascii_uppercase())
            || source.contains('\\')
            || source
                .split('/')
                .any(|part| matches!(part, "" | "." | ".."))
    }) {
        return None;
    }
    let repo = key(catalog.repo)?;
    let imports = catalog
        .imports
        .into_iter()
        .map(key)
        .collect::<Option<HashSet<_>>>()?;
    let paths = catalog
        .paths
        .into_iter()
        .map(key)
        .collect::<Option<Vec<_>>>()?;
    let mut checkouts: HashSet<_> = paths.iter().map(String::as_str).collect();
    if checkouts.len() != paths.len() {
        // Resolving duplicates requires metadata, removal state, and Git's original order.
        return None;
    }
    checkouts.insert(&repo);
    let roots: Vec<_> = catalog.sources.iter().map(|s| format!("/{s}/")).collect();
    let mut rows = Vec::with_capacity(paths.len());
    for path in &paths {
        let source = roots.iter().position(|root| {
            path.match_indices('/').any(|(start, _)| {
                path[start..].starts_with(root) && checkouts.contains(&path[..start])
            })
        });
        rows.push(json!({
            "selected": path == &repo,
            "imported": imports.contains(path),
            "source": source
        }));
    }
    Some(Value::Array(rows))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drive_spellings_match_without_folding_posix_siblings() {
        let actual = list(json!({
            "repo": "C:\\Project",
            "paths": ["c:/PROJECT", "C:/PROJECT/.agent/tab", "/workspace/Tab", "/workspace/tab"],
            "imports": ["c:\\project\\.agent\\TAB", "/workspace/tab"],
            "sources": [".agent"]
        }));
        assert_eq!(
            actual,
            Some(json!([
                {"selected": true, "imported": false, "source": null},
                {"selected": false, "imported": true, "source": 0},
                {"selected": false, "imported": false, "source": null},
                {"selected": false, "imported": true, "source": null}
            ]))
        );
    }
}
