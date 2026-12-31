use super::AcceptedConnection;
use std::ffi::c_void;
use std::io::{self, Read, Write};
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

const PIPE_ACCESS_DUPLEX: u32 = 0x0000_0003;
const FILE_FLAG_OVERLAPPED: u32 = 0x4000_0000;
const FILE_FLAG_FIRST_PIPE_INSTANCE: u32 = 0x0008_0000;
const PIPE_TYPE_BYTE: u32 = 0x0000_0000;
const PIPE_READMODE_BYTE: u32 = 0x0000_0000;
const PIPE_WAIT: u32 = 0x0000_0000;
const PIPE_REJECT_REMOTE_CLIENTS: u32 = 0x0000_0008;
const PIPE_UNLIMITED_INSTANCES: u32 = 255;
const ERROR_IO_PENDING: u32 = 997;
const ERROR_PIPE_CONNECTED: u32 = 535;
const ERROR_BROKEN_PIPE: u32 = 109;
const ERROR_PIPE_BUSY: u32 = 231;
const ERROR_ACCESS_DENIED: u32 = 5;
const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
const TOKEN_QUERY: u32 = 0x0008;
const TOKEN_USER_INFO_CLASS: u32 = 1;
const SDDL_REVISION_1: u32 = 1;
const WAIT_OBJECT_0: u32 = 0;
const WAIT_TIMEOUT: u32 = 258;
const INFINITE: u32 = 0xFFFF_FFFF;

#[repr(C)]
struct SecurityAttributes {
    n_length: u32,
    lp_security_descriptor: *mut c_void,
    b_inherit_handle: i32,
}

#[repr(C)]
struct Overlapped {
    internal: usize,
    internal_high: usize,
    offset: u32,
    offset_high: u32,
    h_event: *mut c_void,
}

#[repr(C)]
struct SidAndAttributes {
    sid: *mut c_void,
    attributes: u32,
}

#[repr(C)]
struct TokenUser {
    user: SidAndAttributes,
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateNamedPipeW(
        lp_name: *const u16,
        dw_open_mode: u32,
        dw_pipe_mode: u32,
        n_max_instances: u32,
        n_out_buffer_size: u32,
        n_in_buffer_size: u32,
        n_default_time_out: u32,
        lp_security_attributes: *mut SecurityAttributes,
    ) -> *mut c_void;
    fn ConnectNamedPipe(h_named_pipe: *mut c_void, lp_overlapped: *mut Overlapped) -> i32;
    fn DisconnectNamedPipe(h_named_pipe: *mut c_void) -> i32;
    fn ReadFile(
        h_file: *mut c_void,
        lp_buffer: *mut c_void,
        n_number_of_bytes_to_read: u32,
        lp_number_of_bytes_read: *mut u32,
        lp_overlapped: *mut Overlapped,
    ) -> i32;
    fn WriteFile(
        h_file: *mut c_void,
        lp_buffer: *const c_void,
        n_number_of_bytes_to_write: u32,
        lp_number_of_bytes_written: *mut u32,
        lp_overlapped: *mut Overlapped,
    ) -> i32;
    fn CreateEventW(
        lp_event_attributes: *mut c_void,
        b_manual_reset: i32,
        b_initial_state: i32,
        lp_name: *const u16,
    ) -> *mut c_void;
    fn SetEvent(h_event: *mut c_void) -> i32;
    fn WaitForSingleObject(h_handle: *mut c_void, dw_milliseconds: u32) -> u32;
    fn WaitForMultipleObjects(
        n_count: u32,
        lp_handles: *const *mut c_void,
        b_wait_all: i32,
        dw_milliseconds: u32,
    ) -> u32;
    fn GetOverlappedResult(
        h_file: *mut c_void,
        lp_overlapped: *mut Overlapped,
        lp_number_of_bytes_transferred: *mut u32,
        b_wait: i32,
    ) -> i32;
    fn CancelIoEx(h_file: *mut c_void, lp_overlapped: *mut Overlapped) -> i32;
    fn CloseHandle(h_object: *mut c_void) -> i32;
    fn GetLastError() -> u32;
    fn GetCurrentProcess() -> *mut c_void;
    fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
}

#[link(name = "advapi32")]
extern "system" {
    fn OpenProcessToken(
        process_handle: *mut c_void,
        desired_access: u32,
        token_handle: *mut *mut c_void,
    ) -> i32;
    fn GetTokenInformation(
        token_handle: *mut c_void,
        token_information_class: u32,
        token_information: *mut c_void,
        token_information_length: u32,
        return_length: *mut u32,
    ) -> i32;
    fn ConvertSidToStringSidW(sid: *mut c_void, string_sid: *mut *mut u16) -> i32;
    fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
        string_security_descriptor: *const u16,
        string_sd_revision: u32,
        security_descriptor: *mut *mut c_void,
        security_descriptor_size: *mut u32,
    ) -> i32;
}

fn invalid_handle() -> *mut c_void {
    -1isize as *mut c_void
}

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

struct OwnedSecurityDescriptor(*mut c_void);

// SAFETY: Windows security descriptors allocated by LocalAlloc are immutable once built.
unsafe impl Send for OwnedSecurityDescriptor {}
// SAFETY: Windows security descriptors allocated by LocalAlloc are immutable once built.
unsafe impl Sync for OwnedSecurityDescriptor {}

impl Drop for OwnedSecurityDescriptor {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: pointer was allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW.
            unsafe {
                LocalFree(self.0);
            }
        }
    }
}

fn build_owner_only_sd() -> Result<OwnedSecurityDescriptor, String> {
    let mut token: *mut c_void = ptr::null_mut();
    // SAFETY: GetCurrentProcess returns pseudo-handle; OpenProcessToken initializes `token`.
    let ok = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) };
    if ok == 0 || token.is_null() {
        return Err("OpenProcessToken failed".to_string());
    }
    struct TokenGuard(*mut c_void);
    impl Drop for TokenGuard {
        fn drop(&mut self) {
            // SAFETY: valid handle returned by OpenProcessToken.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
    let _token_guard = TokenGuard(token);

    let mut needed: u32 = 0;
    // SAFETY: querying required buffer size with null buffer returns ERROR_INSUFFICIENT_BUFFER.
    unsafe {
        GetTokenInformation(token, TOKEN_USER_INFO_CLASS, ptr::null_mut(), 0, &mut needed);
    }
    // SAFETY: GetLastError reads thread-local Win32 error code.
    let err = unsafe { GetLastError() };
    if needed == 0 || err != ERROR_INSUFFICIENT_BUFFER {
        return Err(format!("GetTokenInformation size failed: {err}"));
    }
    let word_count = (needed as usize).div_ceil(std::mem::size_of::<usize>());
    let mut buf = vec![0usize; word_count];
    // SAFETY: `buf` is pointer-aligned and at least `needed` bytes writable.
    let ok = unsafe {
        GetTokenInformation(
            token,
            TOKEN_USER_INFO_CLASS,
            buf.as_mut_ptr().cast::<c_void>(),
            needed,
            &mut needed,
        )
    };
    if ok == 0 {
        return Err("GetTokenInformation failed".to_string());
    }
    // SAFETY: buffer begins with TOKEN_USER as populated by GetTokenInformation(TokenUser).
    let user_sid = unsafe { (*(buf.as_ptr().cast::<TokenUser>())).user.sid };
    let mut sid_ptr: *mut u16 = ptr::null_mut();
    // SAFETY: ConvertSidToStringSidW allocates a wide NUL-terminated SID string via LocalAlloc.
    let ok = unsafe { ConvertSidToStringSidW(user_sid, &mut sid_ptr) };
    if ok == 0 || sid_ptr.is_null() {
        return Err("ConvertSidToStringSidW failed".to_string());
    }
    let sid_str = {
        let mut len = 0usize;
        // SAFETY: sid_ptr is NUL-terminated wide string allocated by Windows.
        unsafe {
            while *sid_ptr.add(len) != 0 {
                len += 1;
            }
            let slice = std::slice::from_raw_parts(sid_ptr, len);
            let s = String::from_utf16_lossy(slice);
            LocalFree(sid_ptr.cast::<c_void>());
            s
        }
    };
    let sddl = to_wide(&format!("D:P(A;;GA;;;{sid_str})"));
    let mut sd: *mut c_void = ptr::null_mut();
    // SAFETY: converts valid wide SDDL string into LocalAlloc security descriptor.
    let ok = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut sd,
            ptr::null_mut(),
        )
    };
    if ok == 0 || sd.is_null() {
        return Err("ConvertStringSecurityDescriptorToSecurityDescriptorW failed".to_string());
    }
    Ok(OwnedSecurityDescriptor(sd))
}

struct OwnedPipeHandle {
    raw: *mut c_void,
    cancelled: AtomicBool,
}

// SAFETY: Win32 overlapped pipe handles can be shared across reader/writer threads.
unsafe impl Send for OwnedPipeHandle {}
// SAFETY: Win32 overlapped pipe handles can be shared across reader/writer threads.
unsafe impl Sync for OwnedPipeHandle {}

impl OwnedPipeHandle {
    fn cancel(&self) {
        if !self.cancelled.swap(true, Ordering::AcqRel) {
            // SAFETY: CancelIoEx cancels pending overlapped I/O on a valid open pipe handle.
            unsafe {
                CancelIoEx(self.raw, ptr::null_mut());
            }
        }
    }
}

impl Drop for OwnedPipeHandle {
    fn drop(&mut self) {
        // SAFETY: DisconnectNamedPipe + CloseHandle release our owned server pipe instance.
        unsafe {
            DisconnectNamedPipe(self.raw);
            CloseHandle(self.raw);
        }
    }
}

struct OwnedEvent(*mut c_void);

// SAFETY: Win32 manual-reset event handles can be moved across threads.
unsafe impl Send for OwnedEvent {}
// SAFETY: Win32 manual-reset event handles can be waited on and signaled across threads.
unsafe impl Sync for OwnedEvent {}

impl OwnedEvent {
    fn new() -> io::Result<Self> {
        // SAFETY: creates an unnamed manual-reset event.
        let h = unsafe { CreateEventW(ptr::null_mut(), 1, 0, ptr::null()) };
        if h.is_null() {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(h))
    }

    fn signal(&self) {
        // SAFETY: signals a valid manual-reset event handle created by CreateEventW.
        unsafe {
            let _ = SetEvent(self.0);
        }
    }
}

impl Drop for OwnedEvent {
    fn drop(&mut self) {
        // SAFETY: closes event handle created by CreateEventW.
        unsafe {
            CloseHandle(self.0);
        }
    }
}

struct OverlappedPipeReader {
    pipe: Arc<OwnedPipeHandle>,
    event: OwnedEvent,
    timeout_ms: Arc<std::sync::atomic::AtomicU32>,
}

impl Read for OverlappedPipeReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.pipe.cancelled.load(Ordering::Acquire) {
            return Ok(0);
        }
        let mut ov = Overlapped {
            internal: 0,
            internal_high: 0,
            offset: 0,
            offset_high: 0,
            h_event: self.event.0,
        };
        let to_read = buf.len().min(u32::MAX as usize) as u32;
        let mut transferred: u32 = 0;
        // SAFETY: `buf` stays pinned until GetOverlappedResult completes or I/O is cancelled.
        let ok = unsafe {
            ReadFile(
                self.pipe.raw,
                buf.as_mut_ptr().cast::<c_void>(),
                to_read,
                &mut transferred,
                &mut ov,
            )
        };
        if ok != 0 {
            return Ok(transferred as usize);
        }
        // SAFETY: GetLastError reads thread-local Win32 error code.
        let err = unsafe { GetLastError() };
        if err == ERROR_BROKEN_PIPE {
            return Ok(0);
        }
        if err != ERROR_IO_PENDING {
            return Err(io::Error::from_raw_os_error(err as i32));
        }
        let wait_ms = self.timeout_ms.load(Ordering::Acquire);
        // SAFETY: waits for the overlapped ReadFile event.
        let wait = unsafe { WaitForSingleObject(self.event.0, wait_ms) };
        if wait == WAIT_TIMEOUT {
            // SAFETY: cancel only this specific overlapped read before returning so `buf` is not aliased.
            unsafe {
                CancelIoEx(self.pipe.raw, &mut ov);
                let mut dummy: u32 = 0;
                GetOverlappedResult(self.pipe.raw, &mut ov, &mut dummy, 1);
            }
            return Err(io::Error::new(io::ErrorKind::TimedOut, "pipe read timeout"));
        }
        if wait != WAIT_OBJECT_0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: overlapped ReadFile completed; retrieve transferred byte count.
        let res = unsafe { GetOverlappedResult(self.pipe.raw, &mut ov, &mut transferred, 1) };
        if res == 0 {
            // SAFETY: GetLastError reads thread-local Win32 error code.
            let err = unsafe { GetLastError() };
            if err == ERROR_BROKEN_PIPE {
                return Ok(0);
            }
            return Err(io::Error::from_raw_os_error(err as i32));
        }
        Ok(transferred as usize)
    }
}

struct OverlappedPipeWriter {
    pipe: Arc<OwnedPipeHandle>,
    event: OwnedEvent,
}

impl Write for OverlappedPipeWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if self.pipe.cancelled.load(Ordering::Acquire) {
            return Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "pipe controller closed",
            ));
        }
        let mut ov = Overlapped {
            internal: 0,
            internal_high: 0,
            offset: 0,
            offset_high: 0,
            h_event: self.event.0,
        };
        let to_write = buf.len().min(u32::MAX as usize) as u32;
        let mut transferred: u32 = 0;
        // SAFETY: `buf` remains live until GetOverlappedResult completes.
        let ok = unsafe {
            WriteFile(
                self.pipe.raw,
                buf.as_ptr().cast::<c_void>(),
                to_write,
                &mut transferred,
                &mut ov,
            )
        };
        if ok != 0 {
            return Ok(transferred as usize);
        }
        // SAFETY: GetLastError reads thread-local Win32 error code.
        let err = unsafe { GetLastError() };
        if err != ERROR_IO_PENDING {
            return Err(io::Error::from_raw_os_error(err as i32));
        }
        // SAFETY: waits for overlapped WriteFile completion.
        let res = unsafe { GetOverlappedResult(self.pipe.raw, &mut ov, &mut transferred, 1) };
        if res == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(transferred as usize)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub struct PlatformListener {
    pipe_name_wide: Vec<u16>,
    sd: OwnedSecurityDescriptor,
    pending_first: std::sync::Mutex<Option<*mut c_void>>,
    shutdown_event: Arc<OwnedEvent>,
}

// SAFETY: `pending_first` holds an owned server pipe handle moved to accept loop on one thread.
unsafe impl Send for PlatformListener {}

impl PlatformListener {
    pub fn bind(endpoint: &str) -> Result<Self, (i32, String)> {
        let sd = build_owner_only_sd().map_err(|err| (1, err))?;
        let pipe_name_wide = to_wide(endpoint);
        let shutdown_event = Arc::new(
            OwnedEvent::new().map_err(|err| (1, format!("CreateEventW failed: {err}")))?,
        );
        let first = Self::create_instance(&pipe_name_wide, &sd, true)?;
        Ok(Self {
            pipe_name_wide,
            sd,
            pending_first: std::sync::Mutex::new(Some(first)),
            shutdown_event,
        })
    }

    pub fn wake_handle(&self) -> Arc<dyn Fn() + Send + Sync> {
        let event = Arc::clone(&self.shutdown_event);
        Arc::new(move || event.signal())
    }

    fn create_instance(
        pipe_name_wide: &[u16],
        sd: &OwnedSecurityDescriptor,
        first: bool,
    ) -> Result<*mut c_void, (i32, String)> {
        let mut sa = SecurityAttributes {
            n_length: std::mem::size_of::<SecurityAttributes>() as u32,
            lp_security_descriptor: sd.0,
            b_inherit_handle: 0,
        };
        let mut open_mode = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED;
        if first {
            open_mode |= FILE_FLAG_FIRST_PIPE_INSTANCE;
        }
        // SAFETY: creates a named pipe with owner-only DACL and remote clients rejected.
        let h = unsafe {
            CreateNamedPipeW(
                pipe_name_wide.as_ptr(),
                open_mode,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES,
                64 * 1024,
                64 * 1024,
                0,
                &mut sa,
            )
        };
        if h == invalid_handle() || h.is_null() {
            // SAFETY: GetLastError reads thread-local Win32 error code.
            let err = unsafe { GetLastError() };
            let code = if first && (err == ERROR_ACCESS_DENIED || err == ERROR_PIPE_BUSY) {
                2
            } else {
                1
            };
            return Err((code, format!("CreateNamedPipeW failed: {err}")));
        }
        Ok(h)
    }

    pub fn accept_poll(
        &self,
        shutdown_flag: &AtomicBool,
    ) -> Result<Option<AcceptedConnection>, io::Error> {
        // Before the handle is taken: a failure here must not leak it.
        let event = OwnedEvent::new()?;
        let handle = {
            let mut guard = self
                .pending_first
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(first) = guard.take() {
                first
            } else {
                Self::create_instance(&self.pipe_name_wide, &self.sd, false)
                    .map_err(|(_, msg)| io::Error::other(msg))?
            }
        };
        let mut ov = Overlapped {
            internal: 0,
            internal_high: 0,
            offset: 0,
            offset_high: 0,
            h_event: event.0,
        };
        // SAFETY: overlapped ConnectNamedPipe on valid server pipe handle.
        let ok = unsafe { ConnectNamedPipe(handle, &mut ov) };
        let mut connected = ok != 0;
        if !connected {
            // SAFETY: GetLastError reads thread-local Win32 error code.
            let err = unsafe { GetLastError() };
            if err == ERROR_PIPE_CONNECTED {
                connected = true;
            } else if err == ERROR_IO_PENDING {
                let handles = [event.0, self.shutdown_event.0];
                loop {
                    if shutdown_flag.load(Ordering::Acquire) {
                        // SAFETY: cancel pending ConnectNamedPipe before closing handle.
                        unsafe {
                            CancelIoEx(handle, &mut ov);
                            let mut dummy: u32 = 0;
                            GetOverlappedResult(handle, &mut ov, &mut dummy, 1);
                            CloseHandle(handle);
                        }
                        return Ok(None);
                    }
                    // SAFETY: wait on either ConnectNamedPipe completion or shutdown_event.
                    let wait = unsafe {
                        WaitForMultipleObjects(
                            handles.len() as u32,
                            handles.as_ptr(),
                            0,
                            INFINITE,
                        )
                    };
                    if wait == WAIT_OBJECT_0 {
                        let mut dummy: u32 = 0;
                        // SAFETY: ConnectNamedPipe event signaled.
                        let res = unsafe { GetOverlappedResult(handle, &mut ov, &mut dummy, 1) };
                        if res != 0 {
                            connected = true;
                            break;
                        }
                        // Before CloseHandle, which can overwrite the error code.
                        let error = io::Error::last_os_error();
                        // SAFETY: close failed handle before returning error.
                        unsafe {
                            CloseHandle(handle);
                        }
                        return Err(error);
                    } else if wait == WAIT_OBJECT_0 + 1 {
                        continue;
                    } else {
                        // Before the cleanup calls, which can overwrite the error code.
                        let error = io::Error::last_os_error();
                        // SAFETY: cancel overlapped op before closing handle on wait failure.
                        unsafe {
                            CancelIoEx(handle, &mut ov);
                            let mut dummy: u32 = 0;
                            GetOverlappedResult(handle, &mut ov, &mut dummy, 1);
                            CloseHandle(handle);
                        }
                        return Err(error);
                    }
                }
            } else {
                // SAFETY: close handle on ConnectNamedPipe failure.
                unsafe {
                    CloseHandle(handle);
                }
                return Err(io::Error::from_raw_os_error(err as i32));
            }
        }
        if !connected {
            // SAFETY: handle is unused.
            unsafe {
                CloseHandle(handle);
            }
            return Ok(None);
        }
        // Pre-create the next listening pipe instance before returning so the next client
        // (e.g. probe followed immediately by connect) never sees a zero-instance ENOENT/EBUSY gap.
        if !shutdown_flag.load(Ordering::Acquire) {
            if let Ok(next_handle) =
                Self::create_instance(&self.pipe_name_wide, &self.sd, false)
            {
                let mut guard = self
                    .pending_first
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if guard.is_none() {
                    *guard = Some(next_handle);
                } else {
                    // SAFETY: closes redundant handle if another instance was already queued.
                    unsafe {
                        CloseHandle(next_handle);
                    }
                }
            }
        }
        let pipe = Arc::new(OwnedPipeHandle {
            raw: handle,
            cancelled: AtomicBool::new(false),
        });
        let timeout_ms = Arc::new(std::sync::atomic::AtomicU32::new(INFINITE));
        let reader = OverlappedPipeReader {
            pipe: Arc::clone(&pipe),
            event: OwnedEvent::new()?,
            timeout_ms: Arc::clone(&timeout_ms),
        };
        let writer = OverlappedPipeWriter {
            pipe: Arc::clone(&pipe),
            event: OwnedEvent::new()?,
        };
        let cancel_pipe = Arc::clone(&pipe);
        let timeout_setter = Arc::clone(&timeout_ms);
        Ok(Some(AcceptedConnection {
            reader: Box::new(reader),
            writer: Box::new(writer),
            cancel: Arc::new(move || cancel_pipe.cancel()),
            set_read_timeout: Box::new(move |dur| {
                let ms = dur
                    .map(|d| d.as_millis().min((INFINITE - 1) as u128) as u32)
                    .unwrap_or(INFINITE);
                timeout_setter.store(ms, Ordering::Release);
            }),
        }))
    }

    pub fn cleanup(&self) {
        let mut guard = self
            .pending_first
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(first) = guard.take() {
            // SAFETY: closes unused server pipe instance on shutdown.
            unsafe {
                CloseHandle(first);
            }
        }
    }
}
