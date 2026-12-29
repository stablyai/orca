use crate::portable_seal::{verify_seal, LAUNCHER};
use std::ffi::{c_void, OsStr};
use std::mem::size_of;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr;

const PUBLISHERS: [&str; 2] = ["SignPath Foundation", "Lovecast Inc. d/b/a Stably AI"];

const WTD_UI_NONE: u32 = 2;
const WTD_REVOKE_NONE: u32 = 0;
const WTD_CHOICE_FILE: u32 = 1;
const WTD_STATEACTION_VERIFY: u32 = 1;
const WTD_STATEACTION_CLOSE: u32 = 2;
const WTD_CACHE_ONLY_URL_RETRIEVAL: u32 = 0x1000;
const CERT_NAME_SIMPLE_DISPLAY_TYPE: u32 = 4;

#[repr(C)]
struct Guid(u32, u16, u16, [u8; 8]);

const GENERIC_VERIFY_V2: Guid = Guid(
    0x00AA_C56B,
    0xCD44,
    0x11D0,
    [0x8C, 0xC2, 0x00, 0xC0, 0x4F, 0xC2, 0x95, 0xEE],
);

#[repr(C)]
struct FileInfo {
    size: u32,
    path: *const u16,
    file: *mut c_void,
    known_subject: *const Guid,
}

#[repr(C)]
struct TrustData {
    size: u32,
    policy_callback: *mut c_void,
    sip_client: *mut c_void,
    ui_choice: u32,
    revocation: u32,
    union_choice: u32,
    file: *mut FileInfo,
    state_action: u32,
    state: *mut c_void,
    url: *const u16,
    provider_flags: u32,
    ui_context: u32,
    signature_settings: *mut c_void,
}

// Leading fields of CRYPT_PROVIDER_CERT.
#[repr(C)]
struct ProviderCert {
    size: u32,
    certificate: *const c_void,
}

#[link(name = "wintrust")]
extern "system" {
    fn WinVerifyTrust(window: *mut c_void, action: *const Guid, data: *mut TrustData) -> i32;
    fn WTHelperProvDataFromStateData(state: *mut c_void) -> *mut c_void;
    fn WTHelperGetProvSignerFromChain(
        provider: *mut c_void,
        signer: u32,
        counter_signer: i32,
        counter_index: u32,
    ) -> *mut c_void;
    fn WTHelperGetProvCertFromChain(signer: *mut c_void, index: u32) -> *const ProviderCert;
}

#[link(name = "crypt32")]
extern "system" {
    fn CertGetNameStringW(
        certificate: *const c_void,
        name_type: u32,
        flags: u32,
        type_data: *const c_void,
        name: *mut u16,
        length: u32,
    ) -> u32;
}

#[link(name = "version")]
extern "system" {
    fn GetFileVersionInfoSizeW(path: *const u16, handle: *mut u32) -> u32;
    fn GetFileVersionInfoW(path: *const u16, handle: u32, length: u32, data: *mut c_void) -> i32;
    fn VerQueryValueW(
        data: *const c_void,
        query: *const u16,
        value: *mut *const c_void,
        length: *mut u32,
    ) -> i32;
}

/// The launcher's signature vouches for its seal, and the seal for every other file.
pub fn verify_application(directory: &Path, version: &str) -> Result<(), String> {
    let path = directory.join(LAUNCHER);
    let publisher = verified_publisher(&path)?;
    if !PUBLISHERS.contains(&publisher.as_str()) {
        return Err(format!("Unknown Orca publisher: {publisher}"));
    }
    // SignPath Foundation signs many projects, so the publisher alone does not identify Orca.
    verify_identity(&path)?;
    verify_seal(directory, version)
}

fn verified_publisher(path: &Path) -> Result<String, String> {
    let wide_path = wide(path.as_os_str());
    let mut file = FileInfo {
        size: size_of::<FileInfo>() as u32,
        path: wide_path.as_ptr(),
        file: ptr::null_mut(),
        known_subject: ptr::null(),
    };
    let mut data = TrustData {
        size: size_of::<TrustData>() as u32,
        policy_callback: ptr::null_mut(),
        sip_client: ptr::null_mut(),
        ui_choice: WTD_UI_NONE,
        revocation: WTD_REVOKE_NONE,
        union_choice: WTD_CHOICE_FILE,
        file: &mut file,
        state_action: WTD_STATEACTION_VERIFY,
        state: ptr::null_mut(),
        url: ptr::null(),
        provider_flags: WTD_CACHE_ONLY_URL_RETRIEVAL,
        ui_context: 0,
        signature_settings: ptr::null_mut(),
    };
    // SAFETY: the path and both structures outlive the paired VERIFY and CLOSE calls, and the
    // signer is read before CLOSE frees the state.
    let (status, publisher) = unsafe {
        let status = WinVerifyTrust(ptr::null_mut(), &GENERIC_VERIFY_V2, &mut data);
        let publisher = if status == 0 {
            signer_name(data.state)
        } else {
            None
        };
        data.state_action = WTD_STATEACTION_CLOSE;
        WinVerifyTrust(ptr::null_mut(), &GENERIC_VERIFY_V2, &mut data);
        (status, publisher)
    };
    if status != 0 {
        return Err(format!(
            "Invalid Orca signature: {} (0x{:08x})",
            path.display(),
            status as u32
        ));
    }
    publisher.ok_or_else(|| format!("Could not read the signer of {}", path.display()))
}

// SAFETY: `state` must come from a successful VERIFY that has not been closed.
unsafe fn signer_name(state: *mut c_void) -> Option<String> {
    let provider = WTHelperProvDataFromStateData(state);
    if provider.is_null() {
        return None;
    }
    let signer = WTHelperGetProvSignerFromChain(provider, 0, 0, 0);
    if signer.is_null() {
        return None;
    }
    let certificate = WTHelperGetProvCertFromChain(signer, 0);
    if certificate.is_null() || (*certificate).certificate.is_null() {
        return None;
    }
    let mut name = [0u16; 512];
    let length = CertGetNameStringW(
        (*certificate).certificate,
        CERT_NAME_SIMPLE_DISPLAY_TYPE,
        0,
        ptr::null(),
        name.as_mut_ptr(),
        name.len() as u32,
    ) as usize;
    (length > 1).then(|| String::from_utf16_lossy(&name[..length - 1]))
}

fn verify_identity(path: &Path) -> Result<(), String> {
    let strings = VersionStrings::read(path);
    let is = |name: &str, expected: &str| {
        strings
            .as_ref()
            .and_then(|strings| strings.get(name))
            .as_deref()
            == Some(expected)
    };
    if is("ProductName", "Orca") && is("OriginalFilename", "orca-portable.exe") {
        Ok(())
    } else {
        Err(format!("Not an Orca launcher: {}", path.display()))
    }
}

struct VersionStrings {
    data: Vec<u8>,
    prefix: String,
}

impl VersionStrings {
    fn read(path: &Path) -> Option<Self> {
        let wide_path = wide(path.as_os_str());
        // SAFETY: the buffer has the size Windows asked for.
        let data = unsafe {
            let size = GetFileVersionInfoSizeW(wide_path.as_ptr(), &mut 0);
            let mut data = vec![0u8; size as usize];
            if size == 0
                || GetFileVersionInfoW(wide_path.as_ptr(), 0, size, data.as_mut_ptr().cast()) == 0
            {
                return None;
            }
            data
        };
        let (translation, length) = query(&data, r"\VarFileInfo\Translation")?;
        if length < 4 {
            return None;
        }
        // SAFETY: the block holds at least one language and code page pair.
        let [language, code_page] = unsafe { translation.cast::<[u16; 2]>().read_unaligned() };
        let prefix = format!(r"\StringFileInfo\{language:04x}{code_page:04x}\");
        Some(Self { data, prefix })
    }

    fn get(&self, name: &str) -> Option<String> {
        let (value, length) = query(&self.data, &format!("{}{name}", self.prefix))?;
        // SAFETY: for strings Windows reports the length in UTF-16 units inside `data`.
        let units = unsafe { std::slice::from_raw_parts(value.cast::<u16>(), length as usize) };
        let end = units
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(units.len());
        Some(String::from_utf16_lossy(&units[..end]).trim().to_owned())
    }
}

fn query(data: &[u8], name: &str) -> Option<(*const c_void, u32)> {
    let name = wide(OsStr::new(name));
    let mut value = ptr::null();
    let mut length = 0;
    // SAFETY: `data` is an unmodified version block and `name` is terminated.
    let found =
        unsafe { VerQueryValueW(data.as_ptr().cast(), name.as_ptr(), &mut value, &mut length) };
    (found != 0 && !value.is_null() && length != 0).then_some((value, length))
}

fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain(std::iter::once(0)).collect()
}
