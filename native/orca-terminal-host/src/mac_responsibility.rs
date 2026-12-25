//! Makes this host the process macOS holds responsible for its terminals. Otherwise that stays the daemon
//! that started it, and terminals lose Local Network access when that daemon exits (#63342).

use libc::{c_char, c_int, c_short, c_uint, c_void, pid_t, size_t};
use std::ffi::CString;
use std::os::unix::ffi::{OsStrExt, OsStringExt};

/// Added to the restarted host's arguments, so a disclaim macOS ignores cannot restart it forever.
const RESPONSIBLE_FLAG: &str = "--responsible-for-terminals";
const CS_OPS_IDENTITY: c_uint = 11;
const CS_OPS_TEAMID: c_uint = 14;
const POSIX_SPAWN_SETEXEC: c_short = 0x40;

type ResponsiblePid = unsafe extern "C" fn(pid_t) -> pid_t;
type SetDisclaim = unsafe extern "C" fn(*mut libc::posix_spawnattr_t, c_int) -> c_int;

extern "C" {
    fn csops(pid: pid_t, ops: c_uint, buffer: *mut c_void, size: size_t) -> c_int;
}

fn private_symbol(name: &std::ffi::CStr) -> Option<*mut c_void> {
    // SAFETY: `name` is NUL-terminated and RTLD_DEFAULT needs no open handle.
    let symbol = unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) };
    (!symbol.is_null()).then_some(symbol)
}

/// One string from a process's code signature, or None when it is unsigned or has none.
fn signature_field(pid: pid_t, op: c_uint) -> Option<Vec<u8>> {
    let mut buffer = [0_u8; 1024];
    // SAFETY: the kernel writes at most `buffer.len()` bytes into `buffer`.
    if unsafe { csops(pid, op, buffer.as_mut_ptr().cast(), buffer.len()) } != 0 {
        return None;
    }
    // An 8-byte blob header precedes the NUL-terminated string.
    let value: Vec<u8> = buffer[8..]
        .iter()
        .copied()
        .take_while(|b| *b != 0)
        .collect();
    (!value.is_empty()).then_some(value)
}

fn signed_identity(pid: pid_t) -> Option<(Vec<u8>, Vec<u8>)> {
    Some((
        signature_field(pid, CS_OPS_IDENTITY)?,
        signature_field(pid, CS_OPS_TEAMID)?,
    ))
}

/// Restarts this process in place (same PID, files and environment) as its own responsible process.
/// Returns, leaving everything as it was, unless macOS already sees the same signer and app there.
pub(crate) fn take_responsibility_for_terminals() {
    if std::env::args_os().any(|arg| arg == RESPONSIBLE_FLAG) {
        return;
    }
    let (Some(responsible_pid), Some(set_disclaim)) = (
        private_symbol(c"responsibility_get_pid_responsible_for_pid"),
        private_symbol(c"responsibility_spawnattrs_setdisclaim"),
    ) else {
        return;
    };
    // SAFETY: both symbols have had these C signatures since macOS 10.14.
    let (responsible_pid, set_disclaim) = unsafe {
        (
            std::mem::transmute::<*mut c_void, ResponsiblePid>(responsible_pid),
            std::mem::transmute::<*mut c_void, SetDisclaim>(set_disclaim),
        )
    };
    // SAFETY: plain syscalls on integers.
    let (own, responsible) = unsafe {
        let own = libc::getpid();
        (own, responsible_pid(own))
    };
    if responsible <= 0 || responsible == own {
        return;
    }
    // A different identity would be a new app to macOS, without Orca's permissions.
    let identity = signed_identity(own);
    if identity.is_none() || identity != signed_identity(responsible) {
        return;
    }
    let Ok(program) = std::env::current_exe() else {
        return;
    };
    let Ok(program) = CString::new(program.as_os_str().as_bytes()) else {
        return;
    };
    let mut args: Vec<CString> = std::env::args_os()
        .filter_map(|arg| CString::new(arg.into_vec()).ok())
        .collect();
    args.extend(CString::new(RESPONSIBLE_FLAG).ok());
    let mut argv: Vec<*mut c_char> = args.iter().map(|arg| arg.as_ptr().cast_mut()).collect();
    argv.push(std::ptr::null_mut());
    // SAFETY: `attributes` is initialized before use, and `argv` points into `args`, which outlives the call.
    unsafe {
        let mut attributes: libc::posix_spawnattr_t = std::mem::zeroed();
        if libc::posix_spawnattr_init(&mut attributes) != 0 {
            return;
        }
        if libc::posix_spawnattr_setflags(&mut attributes, POSIX_SPAWN_SETEXEC) == 0
            && set_disclaim(&mut attributes, 1) == 0
        {
            // Returns only on failure; success replaces this process.
            libc::posix_spawn(
                std::ptr::null_mut(),
                program.as_ptr(),
                std::ptr::null(),
                &attributes,
                argv.as_ptr(),
                *libc::_NSGetEnviron(),
            );
        }
        libc::posix_spawnattr_destroy(&mut attributes);
    }
}
