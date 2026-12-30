use std::ffi::{c_void, OsString};
use std::fs;
use std::io;
use std::os::windows::ffi::OsStringExt;
use std::path::{Path, PathBuf};

const PROCESS_TERMINATE: u32 = 0x0001;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
const SYNCHRONIZE: u32 = 0x0010_0000;
const WAIT_OBJECT_0: u32 = 0;
const ERROR_INVALID_PARAMETER: i32 = 87;
const PROCESS_COMMAND_LINE_INFORMATION: u32 = 60;

#[link(name = "kernel32")]
extern "system" {
    fn K32EnumProcesses(ids: *mut u32, size: u32, needed: *mut u32) -> i32;
    fn OpenProcess(access: u32, inherit: i32, id: u32) -> *mut c_void;
    fn CloseHandle(handle: *mut c_void) -> i32;
    fn QueryFullProcessImageNameW(
        process: *mut c_void,
        flags: u32,
        name: *mut u16,
        length: *mut u32,
    ) -> i32;
    fn TerminateProcess(process: *mut c_void, code: u32) -> i32;
    fn WaitForSingleObject(handle: *mut c_void, milliseconds: u32) -> u32;
}

#[link(name = "ntdll")]
extern "system" {
    fn NtQueryInformationProcess(
        process: *mut c_void,
        class: u32,
        data: *mut c_void,
        length: u32,
        needed: *mut u32,
    ) -> i32;
}

#[repr(C)]
struct UnicodeString {
    length: u16,
    maximum: u16,
    buffer: *const u16,
}

struct Process(*mut c_void);

impl Process {
    fn open(id: u32, access: u32) -> io::Result<Self> {
        // SAFETY: OpenProcess takes no pointers; the handle is closed on drop.
        let handle = unsafe { OpenProcess(access, 0, id) };
        if handle.is_null() {
            Err(io::Error::last_os_error())
        } else {
            Ok(Self(handle))
        }
    }

    fn image(&self) -> Option<PathBuf> {
        let mut name = vec![0u16; 32768];
        let mut length = name.len() as u32;
        // SAFETY: the buffer and its length match, and the handle is open.
        let found =
            unsafe { QueryFullProcessImageNameW(self.0, 0, name.as_mut_ptr(), &mut length) };
        if found == 0 {
            return None;
        }
        let path = PathBuf::from(OsString::from_wide(&name[..length as usize]));
        // Both sides are canonical, so short names, subst drives and mapped shares compare equal.
        Some(fs::canonicalize(&path).unwrap_or(path))
    }

    fn command_line(&self) -> Option<String> {
        let mut data = vec![0u64; 8192 + 2];
        // SAFETY: the u64 buffer is aligned for UNICODE_STRING, which points into the same buffer.
        unsafe {
            let status = NtQueryInformationProcess(
                self.0,
                PROCESS_COMMAND_LINE_INFORMATION,
                data.as_mut_ptr().cast(),
                (data.len() * 8) as u32,
                &mut 0,
            );
            if status < 0 {
                return None;
            }
            let text = &*data.as_ptr().cast::<UnicodeString>();
            if text.buffer.is_null() {
                return None;
            }
            let units = std::slice::from_raw_parts(text.buffer, usize::from(text.length) / 2);
            Some(String::from_utf16_lossy(units))
        }
    }

    fn wait(&self, milliseconds: u32) -> bool {
        // SAFETY: the handle is open and has SYNCHRONIZE access.
        unsafe { WaitForSingleObject(self.0, milliseconds) == WAIT_OBJECT_0 }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        // SAFETY: the handle is owned and closed once.
        unsafe { CloseHandle(self.0) };
    }
}

pub struct Running {
    id: u32,
    image: PathBuf,
    crash_handler: bool,
}

impl Running {
    pub fn label(&self) -> String {
        let name = self.image.file_stem().unwrap_or_default();
        format!("{} ({})", name.to_string_lossy(), self.id)
    }
}

/// Processes whose executable lies under `application`.
pub fn running_from(application: &Path) -> io::Result<Vec<Running>> {
    let application = match fs::canonicalize(application) {
        Ok(path) => path,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let directory = format!("{}\\", folded(&application));
    let main = format!("{directory}orca.exe");
    let mut found = Vec::new();
    for id in process_ids()? {
        // System and other users' processes cannot be opened; they do not run from this copy.
        let Ok(process) = Process::open(id, PROCESS_QUERY_LIMITED_INFORMATION) else {
            continue;
        };
        let Some(image) = process.image() else {
            continue;
        };
        let path = folded(&image);
        if path.starts_with(&directory) {
            let crash_handler = path == main
                && process
                    .command_line()
                    .is_some_and(|line| is_crash_handler(&line));
            found.push(Running {
                id,
                image,
                crash_handler,
            });
        }
    }
    Ok(found)
}

/// Ends leftover crash handlers, but only when nothing else runs from this copy.
/// The detached terminal daemon keeps Electron's handler alive after Orca quits.
pub fn stop_crash_handlers(running: &[Running]) {
    if !running.iter().all(|process| process.crash_handler) {
        return;
    }
    for target in running {
        let access = PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE;
        let Ok(process) = Process::open(target.id, access) else {
            continue;
        };
        // The id may have been reused since the listing.
        let same = process.image().as_ref() == Some(&target.image)
            && process
                .command_line()
                .is_some_and(|line| is_crash_handler(&line));
        // SAFETY: the handle is open with PROCESS_TERMINATE access.
        if same && unsafe { TerminateProcess(process.0, 1) } != 0 {
            process.wait(5000);
        }
    }
}

/// Returns false when the process is still running after the timeout.
pub fn wait_for_exit(id: u32, milliseconds: u32) -> io::Result<bool> {
    match Process::open(id, SYNCHRONIZE) {
        Ok(process) => Ok(process.wait(milliseconds)),
        Err(error) if error.raw_os_error() == Some(ERROR_INVALID_PARAMETER) => Ok(true),
        Err(error) => Err(error),
    }
}

fn process_ids() -> io::Result<Vec<u32>> {
    let mut ids = vec![0u32; 4096];
    loop {
        let size = (ids.len() * 4) as u32;
        let mut used = 0;
        // SAFETY: the buffer and its size in bytes match.
        if unsafe { K32EnumProcesses(ids.as_mut_ptr(), size, &mut used) } == 0 {
            return Err(io::Error::last_os_error());
        }
        if used < size {
            ids.truncate(used as usize / 4);
            return Ok(ids);
        }
        ids.resize(ids.len() * 2, 0);
    }
}

// The type must be the first real argument; later arguments may quote the same text.
fn is_crash_handler(command_line: &str) -> bool {
    let rest = match command_line.strip_prefix('"') {
        Some(quoted) => quoted.split_once('"').map(|(_, rest)| rest),
        None => command_line.find(' ').map(|space| &command_line[space..]),
    };
    rest.and_then(|rest| rest.split_whitespace().next()) == Some("--type=crashpad-handler")
}

fn folded(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}
