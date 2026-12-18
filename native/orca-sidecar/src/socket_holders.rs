use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;

// Each serialized row is at most 48 bytes. Never publish a truncated holder list.
const MAX_HOLDERS: usize = 4096;

pub fn list(input: Value) -> Option<Value> {
    let wanted: HashSet<u64> = serde_json::from_value(input).ok()?;
    let mut holders = Vec::new();
    let mut seen = 0_u64;
    for process in fs::read_dir("/proc").ok()? {
        let process = process.ok()?;
        let Ok(pid) = process.file_name().to_string_lossy().parse::<u32>() else {
            continue;
        };
        // Processes can exit or deny access between listing /proc and opening fd.
        let Ok(fds) = fs::read_dir(process.path().join("fd")) else {
            continue;
        };
        for fd in fds {
            let Ok(target) = fs::read_link(fd.ok()?.path()) else {
                continue;
            };
            let Some(inode) = target.to_str().and_then(socket_inode) else {
                continue;
            };
            seen += 1;
            if wanted.contains(&inode) {
                if holders.len() >= MAX_HOLDERS {
                    return None;
                }
                holders.push(json!({ "pid": pid, "inode": inode }));
            }
        }
    }
    Some(json!({ "holders": holders, "seen": seen }))
}

fn socket_inode(target: &str) -> Option<u64> {
    let number = target.strip_prefix("socket:[")?.strip_suffix(']')?;
    if !number.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    number.parse().ok()
}
