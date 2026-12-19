use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::{self, Read};

const MAX_INPUT: u64 = 64 * 1024;
const MAX_HOLDERS: usize = 4096;

#[derive(Deserialize)]
struct Request {
    parent: i32,
    inodes: Vec<u64>,
}

#[derive(Serialize)]
struct Holder {
    pid: u32,
    inode: u64,
}

#[derive(Default, Serialize)]
struct Listing {
    holders: Vec<Holder>,
    seen: u64,
}

pub fn run() -> io::Result<()> {
    // SAFETY: these calls only configure this short-lived process and take scalar arguments.
    unsafe {
        libc::alarm(3);
        if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL, 0, 0, 0) != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    let mut input = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_INPUT + 1)
        .read_to_end(&mut input)?;
    if input.len() > MAX_INPUT as usize {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let request: Request = serde_json::from_slice(&input)?;
    // SAFETY: getppid has no arguments. Check for reparenting before the death signal was armed.
    let parent = unsafe { libc::getppid() };
    if request.parent != parent || request.inodes.is_empty() || request.inodes.len() > MAX_HOLDERS {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let listing = list(request.inodes.into_iter().collect())?;
    serde_json::to_writer(io::stdout().lock(), &listing)?;
    Ok(())
}

fn list(wanted: HashSet<u64>) -> io::Result<Option<Listing>> {
    let mut listing = Listing::default();
    for process in fs::read_dir("/proc")?.flatten() {
        let Ok(pid) = process.file_name().to_string_lossy().parse::<u32>() else {
            continue;
        };
        // A process or descriptor can disappear between any two reads.
        let Ok(fds) = fs::read_dir(process.path().join("fd")) else {
            continue;
        };
        for fd in fds.flatten() {
            let Ok(target) = fs::read_link(fd.path()) else {
                continue;
            };
            let Some(inode) = target.to_str().and_then(socket_inode) else {
                continue;
            };
            listing.seen += 1;
            if wanted.contains(&inode) {
                if listing.holders.len() >= MAX_HOLDERS {
                    return Ok(None);
                }
                listing.holders.push(Holder { pid, inode });
            }
        }
    }
    Ok(Some(listing))
}

fn socket_inode(target: &str) -> Option<u64> {
    let number = target.strip_prefix("socket:[")?.strip_suffix(']')?;
    if !number.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    number.parse().ok()
}
