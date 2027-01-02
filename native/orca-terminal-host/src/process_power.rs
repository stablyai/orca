//! Windows power and priority normalization for the PTY host and its children.
//!
//! Windows EcoQoS pins background processes onto efficiency cores unless the process explicitly
//! opts out with `SetProcessInformation(ProcessPowerThrottling)`, and an inherited
//! `IDLE_PRIORITY_CLASS` is not cleared by opting out of EcoQoS. The throttling state is not
//! inherited by children, so the host, its immediate PTY child, and best-effort descendants
//! joining each PTY job are normalized as they appear.

use std::ffi::{c_char, c_void};
use std::sync::{LazyLock, Mutex};

type Handle = *mut c_void;

const PROCESS_POWER_THROTTLING_CURRENT_VERSION: u32 = 1;
const PROCESS_POWER_THROTTLING_EXECUTION_SPEED: u32 = 1;
const PROCESS_POWER_THROTTLING_INFO_CLASS: i32 = 4;
const IDLE_PRIORITY_CLASS: u32 = 0x0000_0040;
const NORMAL_PRIORITY_CLASS: u32 = 0x0000_0020;
const PROCESS_SET_INFORMATION: u32 = 0x0200;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
const JOB_OBJECT_ASSOCIATE_COMPLETION_PORT_CLASS: u32 = 7;
const JOB_OBJECT_MSG_NEW_PROCESS: u32 = 6;
const ERROR_INVALID_HANDLE: i32 = 6;
const ERROR_ABANDONED_WAIT_0: i32 = 735;
const INVALID_HANDLE_VALUE: Handle = -1isize as Handle;
const INFINITE: u32 = 0xFFFF_FFFF;
// Retained for process lifetime once a watcher thread owns the port.
static COMPLETION_PORT: Mutex<Option<usize>> = Mutex::new(None);

#[repr(C)]
struct ProcessPowerThrottlingState {
    version: u32,
    control_mask: u32,
    state_mask: u32,
}

#[repr(C)]
struct JobObjectAssociateCompletionPort {
    completion_key: usize,
    completion_port: Handle,
}

type SetProcessInformationFn = unsafe extern "system" fn(Handle, i32, *const c_void, u32) -> i32;

extern "system" {
    fn GetCurrentProcess() -> Handle;
    fn GetPriorityClass(process: Handle) -> u32;
    fn SetPriorityClass(process: Handle, priority_class: u32) -> i32;
    fn GetModuleHandleA(module_name: *const c_char) -> Handle;
    fn GetProcAddress(module: Handle, proc_name: *const u8) -> *const c_void;
    fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> Handle;
    fn CloseHandle(object: Handle) -> i32;
    fn CreateIoCompletionPort(
        file_handle: Handle,
        existing_completion_port: Handle,
        completion_key: usize,
        number_of_concurrent_threads: u32,
    ) -> Handle;
    fn SetInformationJobObject(
        job: Handle,
        info_class: u32,
        info: *const c_void,
        info_len: u32,
    ) -> i32;
    fn GetQueuedCompletionStatus(
        completion_port: Handle,
        bytes_transferred: *mut u32,
        completion_key: *mut usize,
        overlapped: *mut *mut c_void,
        timeout: u32,
    ) -> i32;
}

/// Resolves `SetProcessInformation` at runtime so pre-Win8 builds still load and run the host.
fn set_process_information() -> Option<SetProcessInformationFn> {
    static RESOLVED: LazyLock<Option<SetProcessInformationFn>> = LazyLock::new(|| {
        // SAFETY: kernel32 is loaded in every Win32 process; GetModuleHandleA only reads its module table.
        let kernel32 = unsafe { GetModuleHandleA(c"kernel32.dll".as_ptr()) };
        if kernel32.is_null() {
            return None;
        }
        // SAFETY: the literal is NUL-terminated and names the exported function.
        let address =
            unsafe { GetProcAddress(kernel32, c"SetProcessInformation".as_ptr().cast::<u8>()) };
        if address.is_null() {
            return None;
        }
        // SAFETY: `address` is kernel32's SetProcessInformation export, whose ABI matches this type.
        Some(unsafe { std::mem::transmute::<*const c_void, SetProcessInformationFn>(address) })
    });
    *RESOLVED
}

fn opt_out_of_power_throttling_handle(process: Handle) {
    if let Some(set_process_information) = set_process_information() {
        let state = ProcessPowerThrottlingState {
            version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            control_mask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
            state_mask: 0,
        };
        // SAFETY: `process` is a valid process handle and `state` matches PROCESS_POWER_THROTTLING_STATE.
        // Older Windows builds without ProcessPowerThrottling reject the call; ignore the result.
        let _ = unsafe {
            set_process_information(
                process,
                PROCESS_POWER_THROTTLING_INFO_CLASS,
                (&state as *const ProcessPowerThrottlingState).cast::<c_void>(),
                std::mem::size_of::<ProcessPowerThrottlingState>() as u32,
            )
        };
    }
    // SAFETY: GetPriorityClass and SetPriorityClass accept a valid process handle.
    let needs_normal_priority = unsafe { GetPriorityClass(process) == IDLE_PRIORITY_CLASS };
    if needs_normal_priority {
        // SAFETY: Same valid process handle; raising an idle process to normal needs no privilege.
        let _ = unsafe { SetPriorityClass(process, NORMAL_PRIORITY_CLASS) };
    }
}

/// Normalizes this host process before it spawns any PTY children.
pub fn opt_out_current_process() {
    // SAFETY: GetCurrentProcess returns the pseudo-handle for this process.
    let current = unsafe { GetCurrentProcess() };
    opt_out_of_power_throttling_handle(current);
}

/// Normalizes a freshly created child, typically while it is still suspended.
pub fn opt_out_of_power_throttling(process: Handle) {
    opt_out_of_power_throttling_handle(process);
}

fn opt_out_process_id(process_id: u32) {
    if process_id == 0 {
        return;
    }
    // SAFETY: OpenProcess returns an owned handle or null for an exited/protected process.
    let process = unsafe {
        OpenProcess(
            PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION,
            0,
            process_id,
        )
    };
    if process.is_null() {
        return;
    }
    opt_out_of_power_throttling_handle(process);
    // SAFETY: `process` is owned by this call and closed once.
    let _ = unsafe { CloseHandle(process) };
}

fn completion_port() -> Handle {
    let mut cached = COMPLETION_PORT.lock().unwrap_or_else(|error| error.into_inner());
    if let Some(raw) = *cached {
        return raw as Handle;
    }
    // SAFETY: INVALID_HANDLE_VALUE creates a new, unbound I/O completion port.
    let port = unsafe { CreateIoCompletionPort(INVALID_HANDLE_VALUE, std::ptr::null_mut(), 0, 1) };
    if port.is_null() {
        eprintln!(
            "[orca-terminal-host] failed to create power throttling completion port: {}",
            std::io::Error::last_os_error()
        );
        return std::ptr::null_mut();
    }
    let raw = port as usize;
    match std::thread::Builder::new()
        .name("orca-pty-power".to_string())
        .spawn(move || watch_port(raw as Handle, raw))
    {
        Ok(_) => {
            *cached = Some(raw);
            raw as Handle
        }
        Err(error) => {
            eprintln!("[orca-terminal-host] failed to start power throttling watcher: {error}");
            // SAFETY: `port` is owned by this call and no watcher thread exists yet.
            let _ = unsafe { CloseHandle(port) };
            std::ptr::null_mut()
        }
    }
}

fn release_completion_port(raw: usize) {
    let mut cached = COMPLETION_PORT.lock().unwrap_or_else(|error| error.into_inner());
    if *cached == Some(raw) {
        *cached = None;
    }
}

fn watch_port(port: Handle, raw: usize) {
    loop {
        let mut message: u32 = 0;
        let mut completion_key: usize = 0;
        let mut overlapped: *mut c_void = std::ptr::null_mut();
        // SAFETY: `port` is an I/O completion port owned for the lifetime of this process.
        let ok = unsafe {
            GetQueuedCompletionStatus(
                port,
                &mut message,
                &mut completion_key,
                &mut overlapped,
                INFINITE,
            )
        };
        if ok == 0 {
            let error = std::io::Error::last_os_error();
            if matches!(
                error.raw_os_error(),
                Some(ERROR_INVALID_HANDLE | ERROR_ABANDONED_WAIT_0)
            ) {
                eprintln!(
                    "[orca-terminal-host] power throttling watcher port closed: {error}; stopping"
                );
                // Handle is already closed or invalid; clear the cache without double-closing it.
                release_completion_port(raw);
                break;
            }
            eprintln!(
                "[orca-terminal-host] power throttling watcher retrying after GetQueuedCompletionStatus error: {error}"
            );
            std::thread::sleep(std::time::Duration::from_millis(50));
            continue;
        }
        if message == JOB_OBJECT_MSG_NEW_PROCESS {
            // SAFETY: For NEW_PROCESS notifications, lpOverlapped is the new process id.
            let process_id = overlapped as usize as u32;
            opt_out_process_id(process_id);
        }
    }
}

/// Asks one shared, process-lifetime watcher thread (and IOCP) to normalize processes as they
/// join `job`. Best effort: notifications are handled asynchronously by PID, so a very fast-exiting
/// child or PID reuse can miss or mis-target normalization; the initial child is normalized
/// synchronously while suspended. Failure leaves job behavior unchanged.
pub fn watch_job(job: Handle) {
    let port = completion_port();
    if port.is_null() {
        return;
    }
    let association = JobObjectAssociateCompletionPort {
        completion_key: 0,
        completion_port: port,
    };
    // SAFETY: `job` is a live job handle and `association` matches JOBOBJECT_ASSOCIATE_COMPLETION_PORT.
    let associated = unsafe {
        SetInformationJobObject(
            job,
            JOB_OBJECT_ASSOCIATE_COMPLETION_PORT_CLASS,
            (&association as *const JobObjectAssociateCompletionPort).cast::<c_void>(),
            std::mem::size_of::<JobObjectAssociateCompletionPort>() as u32,
        )
    };
    if associated == 0 {
        eprintln!(
            "[orca-terminal-host] failed to watch PTY job for power throttling: {}",
            std::io::Error::last_os_error()
        );
    }
}
