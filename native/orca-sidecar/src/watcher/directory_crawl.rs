use crate::filter::WatchFilter;
use crate::protocol::WatcherEvent;
#[cfg(target_os = "macos")]
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(target_os = "macos")]
fn read_dir_nofollow_macos(dir: &Path) -> io::Result<Vec<(std::ffi::OsString, Option<bool>, bool)>> {
    use std::ffi::{CString, OsString};
    use std::os::unix::ffi::{OsStrExt, OsStringExt};
    let c_path = CString::new(dir.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "path contains NUL"))?;
    // SAFETY: c_path is a valid NUL-terminated path string.
    let fd = unsafe {
        libc::open(
            c_path.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: fd is a valid open directory descriptor; fdopendir takes ownership on success.
    let dirp = unsafe { libc::fdopendir(fd) };
    if dirp.is_null() {
        let err = io::Error::last_os_error();
        // SAFETY: fdopendir failed so fd is still owned by us.
        unsafe {
            libc::close(fd);
        }
        return Err(err);
    }
    let mut entries = Vec::new();
    loop {
        // SAFETY: clearing thread-local errno before readdir distinguishes EOF from I/O errors.
        unsafe {
            *libc::__error() = 0;
        }
        // SAFETY: dirp is an open DIR* owned by this function.
        let ent = unsafe { libc::readdir(dirp) };
        if ent.is_null() {
            let err = io::Error::last_os_error();
            if err.raw_os_error().unwrap_or(0) != 0 {
                // SAFETY: dirp is valid and closed exactly once here (which also closes fd).
                unsafe {
                    libc::closedir(dirp);
                }
                return Err(err);
            }
            break;
        }
        // SAFETY: ent is a valid dirent pointer returned by readdir.
        let (name_bytes, d_type) = unsafe {
            let name_ptr = (*ent).d_name.as_ptr();
            let cstr = std::ffi::CStr::from_ptr(name_ptr);
            (cstr.to_bytes().to_vec(), (*ent).d_type)
        };
        if name_bytes == b"." || name_bytes == b".." {
            continue;
        }
        let name = OsString::from_vec(name_bytes);
        let (is_dir, is_symlink) = match d_type {
            libc::DT_DIR => (Some(true), false),
            libc::DT_LNK => (Some(false), true),
            libc::DT_REG | libc::DT_FIFO | libc::DT_SOCK | libc::DT_BLK | libc::DT_CHR => {
                (Some(false), false)
            }
            _ => (None, false),
        };
        entries.push((name, is_dir, is_symlink));
    }
    // SAFETY: dirp is closed exactly once here (also closing fd).
    unsafe {
        libc::closedir(dirp);
    }
    Ok(entries)
}

pub(super) fn crawl_dir_tree(
    start: &Path,
    filter: &WatchFilter,
    stop: &AtomicBool,
    include_dir_meta: bool,
    max_synthesized: usize,
    synthesized: &mut Vec<WatcherEvent>,
) -> bool {
    // Never follow a replacement symlink at the crawl root.
    #[cfg(target_os = "windows")]
    let start_probe = filter.to_native_path(start);
    #[cfg(not(target_os = "windows"))]
    let start_probe = start.to_path_buf();
    let Ok(start_meta) = std::fs::symlink_metadata(&start_probe) else {
        return false;
    };
    if !start_meta.is_dir() {
        return false;
    }
    let mut stack = vec![start.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if stop.load(Ordering::Acquire) {
            return false;
        }
        #[cfg(target_os = "macos")]
        {
            let Ok(entries) = read_dir_nofollow_macos(&dir) else {
                continue;
            };
            for (name, dt_is_dir, mut is_symlink) in entries {
                if stop.load(Ordering::Acquire) {
                    return false;
                }
                let child_path = dir.join(&name);
                if filter.is_ignored(&child_path) {
                    continue;
                }
                let is_real_dir = match dt_is_dir {
                    Some(v) => v,
                    None => match std::fs::symlink_metadata(&child_path) {
                        Ok(m) => {
                            is_symlink = m.file_type().is_symlink();
                            m.is_dir()
                        }
                        Err(_) => continue,
                    },
                };
                if is_real_dir {
                    stack.push(child_path.clone());
                }
                if filter.should_emit(&child_path) {
                    if synthesized.len() >= max_synthesized {
                        synthesized.clear();
                        return true;
                    }
                    let pub_is_dir = if include_dir_meta {
                        Some(if is_symlink {
                            std::fs::metadata(&child_path).is_ok_and(|m| m.is_dir())
                        } else {
                            is_real_dir
                        })
                    } else {
                        None
                    };
                    synthesized.push(WatcherEvent {
                        kind: "create",
                        path: child_path.to_string_lossy().into_owned(),
                        is_directory: pub_is_dir,
                    });
                }
            }
        }
        #[cfg(target_os = "windows")]
        {
            let native_dir = filter.to_native_path(&dir);
            if !std::fs::symlink_metadata(&native_dir).is_ok_and(|m| m.is_dir()) {
                continue;
            }
            let Ok(entries) = std::fs::read_dir(&native_dir) else {
                continue;
            };
            for entry in entries.flatten() {
                if stop.load(Ordering::Acquire) {
                    return false;
                }
                let child_path = dir.join(entry.file_name());
                if filter.is_ignored(&child_path) {
                    continue;
                }
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                let is_real_dir = ft.is_dir();
                if is_real_dir {
                    stack.push(child_path.clone());
                }
                if filter.should_emit(&child_path) {
                    if synthesized.len() >= max_synthesized {
                        synthesized.clear();
                        return true;
                    }
                    let pub_is_dir = if include_dir_meta {
                        Some(if ft.is_symlink() {
                            std::fs::metadata(entry.path()).is_ok_and(|m| m.is_dir())
                        } else {
                            is_real_dir
                        })
                    } else {
                        None
                    };
                    synthesized.push(WatcherEvent {
                        kind: "create",
                        path: child_path.to_string_lossy().into_owned(),
                        is_directory: pub_is_dir,
                    });
                }
            }
        }
    }
    false
}
