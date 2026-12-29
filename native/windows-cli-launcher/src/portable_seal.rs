//! Binds every packaged file to the launcher's signature.
//!
//! Before signing, the release appends a digest of the whole application to `orca-portable.exe`,
//! so its signature also covers `app.asar`, libraries and scripts.

use std::ffi::c_void;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::windows::fs::MetadataExt;
use std::path::Path;
use std::ptr;

pub const LAUNCHER: &str = "resources/bin/orca-portable.exe";
const MARKER: &str = "orca-portable-seal";
/// `read_version` checks the content of these two; the launcher has its own signature.
const UNSEALED: [&str; 3] = [LAUNCHER, "resources/package-type", "portable-version.txt"];
/// Only the installer needs these, so the portable package leaves them out.
const INSTALLER_ONLY: [&str; 2] = ["resources/elevate.exe", "resources/app-update.yml"];
/// Signing rewrites the digests recorded in this folder's metadata.
const TEMPLATE: &str = "resources/orcad-template/";

const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
const BCRYPT_SHA256_ALG_HANDLE: usize = 0x41;

#[link(name = "bcrypt")]
extern "system" {
    fn BCryptHash(
        algorithm: *mut c_void,
        secret: *const u8,
        secret_length: u32,
        input: *const u8,
        input_length: u32,
        output: *mut u8,
        output_length: u32,
    ) -> i32;
}

/// Appends the digest to the launcher in an unpacked, not yet signed application.
pub fn seal(application: &Path, version: &str) -> Result<(), String> {
    let digest = tree_digest(application, &INSTALLER_ONLY)?;
    let path = application.join(LAUNCHER);
    if read_seal(&path)?.is_some() {
        return Err(format!("Already sealed: {}", path.display()));
    }
    OpenOptions::new()
        .append(true)
        .open(&path)
        .and_then(|mut file| write!(file, "\n{MARKER} {version} {digest}\n"))
        .map_err(|error| format!("{}: {error}", path.display()))
}

/// The caller must have verified the launcher's signature.
pub fn verify_seal(application: &Path, version: &str) -> Result<(), String> {
    let seal = read_seal(&application.join(LAUNCHER))?
        .ok_or("The Orca package does not list its files.")?;
    if seal == format!("{version} {}", tree_digest(application, &[])?) {
        Ok(())
    } else {
        Err(format!(
            "The files of Orca {version} do not match its signature."
        ))
    }
}

fn read_seal(launcher: &Path) -> Result<Option<String>, String> {
    let mut data = read(launcher)?;
    strip_signature(&mut data);
    while data.last() == Some(&0) {
        data.pop();
    }
    let line = data
        .strip_suffix(b"\n")
        .and_then(|data| data.rsplit(|&byte| byte == b'\n').next())
        .and_then(|line| std::str::from_utf8(line).ok());
    Ok(line
        .and_then(|line| line.strip_prefix(MARKER)?.strip_prefix(' '))
        .map(str::to_owned))
}

fn tree_digest(application: &Path, skipped: &[&str]) -> Result<String, String> {
    let mut files = Vec::new();
    list_files(application, "", &mut files)?;
    files.sort();
    let mut listing = String::new();
    for name in &files {
        if UNSEALED.contains(&name.as_str()) || skipped.contains(&name.as_str()) {
            continue;
        }
        let mut data = read(&application.join(name))?;
        strip_signature(&mut data);
        if is_resealed(name) {
            mask_digests(&mut data);
        }
        listing.push_str(&format!("{} {name}\n", sha256(&data)?));
    }
    sha256(listing.as_bytes())
}

fn list_files(root: &Path, prefix: &str, files: &mut Vec<String>) -> Result<(), String> {
    let directory = root.join(prefix);
    let failed = |error: std::io::Error| format!("{}: {error}", directory.display());
    for entry in fs::read_dir(&directory).map_err(failed)? {
        let entry = entry.map_err(failed)?;
        let metadata = entry.metadata().map_err(failed)?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|name| format!("Unexpected file name: {}", name.to_string_lossy()))?;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(format!("Unexpected link: {prefix}{name}"));
        }
        if metadata.is_dir() {
            list_files(root, &format!("{prefix}{name}/"), files)?;
        } else {
            files.push(format!("{prefix}{name}"));
        }
    }
    Ok(())
}

/// Makes a signed and an unsigned copy of the same executable equal: drops the certificate table
/// and clears the two header fields that signing changes. Other files stay as they are.
fn strip_signature(data: &mut Vec<u8>) {
    let Some((checksum, directory)) = signature_fields(data) else {
        return;
    };
    let table = u32_at(data, directory).unwrap_or(0) as usize;
    let size = u32_at(data, directory + 4).unwrap_or(0) as usize;
    if table != 0 {
        if table <= directory || table.checked_add(size) != Some(data.len()) {
            return;
        }
        data.truncate(table);
    }
    data[checksum..checksum + 4].fill(0);
    data[directory..directory + 8].fill(0);
    // Signing pads the file to eight bytes.
    data.resize(data.len().next_multiple_of(8), 0);
}

/// Offsets of the PE checksum and of the certificate table entry.
fn signature_fields(data: &[u8]) -> Option<(usize, usize)> {
    if !data.starts_with(b"MZ") {
        return None;
    }
    let header = u32_at(data, 0x3c)? as usize;
    if data.get(header..header.checked_add(4)?)? != b"PE\0\0" {
        return None;
    }
    let optional = header + 24;
    let directories = match data.get(optional..optional + 2)? {
        [0x0b, 0x01] => optional + 96,
        [0x0b, 0x02] => optional + 112,
        _ => return None,
    };
    let certificates = directories + 4 * 8;
    data.get(certificates..certificates + 8)?;
    Some((optional + 64, certificates))
}

fn u32_at(data: &[u8], offset: usize) -> Option<u32> {
    let bytes = data.get(offset..offset.checked_add(4)?)?;
    Some(u32::from_le_bytes(bytes.try_into().ok()?))
}

fn is_resealed(name: &str) -> bool {
    name.strip_prefix(TEMPLATE).is_some_and(|name| {
        name == "orcad-template.json" || name.ends_with("/.build-hash") || name.ends_with(".sha256")
    })
}

/// Clears hexadecimal runs of a digest's length; everything else in the metadata stays sealed.
fn mask_digests(data: &mut [u8]) {
    for run in data.split_mut(|byte| !byte.is_ascii_hexdigit()) {
        if matches!(run.len(), 16 | 64) {
            run.fill(b'0');
        }
    }
}

fn read(path: &Path) -> Result<Vec<u8>, String> {
    fs::read(path).map_err(|error| format!("{}: {error}", path.display()))
}

fn sha256(data: &[u8]) -> Result<String, String> {
    let length = u32::try_from(data.len()).map_err(|_| "A packaged file is too large.")?;
    let mut digest = [0u8; 32];
    // SAFETY: both buffers match their lengths; the algorithm is a documented pseudo handle.
    let status = unsafe {
        BCryptHash(
            ptr::without_provenance_mut(BCRYPT_SHA256_ALG_HANDLE),
            ptr::null(),
            0,
            data.as_ptr(),
            length,
            digest.as_mut_ptr(),
            32,
        )
    };
    if status != 0 {
        return Err(format!("SHA-256 failed (0x{:08x})", status as u32));
    }
    Ok(digest.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEMPLATE_JSON: &str = "resources/orcad-template/orcad-template.json";

    fn executable() -> Vec<u8> {
        let mut data = vec![0u8; 0x100];
        data[..2].copy_from_slice(b"MZ");
        data[0x3c] = 0x40;
        data[0x40..0x44].copy_from_slice(b"PE\0\0");
        data[0x58..0x5a].copy_from_slice(&[0x0b, 0x02]);
        data
    }

    fn sign(data: &mut Vec<u8>) {
        data.resize(data.len().next_multiple_of(8), 0);
        let table = data.len() as u32;
        data[0x98..0x9c].fill(7);
        data[0xe8..0xec].copy_from_slice(&table.to_le_bytes());
        data[0xec..0xf0].copy_from_slice(&16u32.to_le_bytes());
        data.extend([9; 16]);
    }

    #[test]
    fn seal_survives_signing_and_refuses_tampering() {
        let root = std::env::temp_dir().join(format!("orca-seal-{}", std::process::id()));
        let write = |name: &str, data: &[u8]| {
            let path = root.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, data).unwrap();
        };
        let accepted = |version: &str| verify_seal(&root, version).is_ok();
        let template = |key: &str, digit: &str| format!("{{\"{key}\":\"{}\"}}", digit.repeat(64));

        write(LAUNCHER, &executable());
        write("library.dll", &executable());
        write("resources/app.asar", b"code");
        write(TEMPLATE_JSON, template("file", "a").as_bytes());
        assert!(!accepted("1.2.3"));
        seal(&root, "1.2.3").unwrap();

        for name in [LAUNCHER, "library.dll"] {
            let mut data = fs::read(root.join(name)).unwrap();
            sign(&mut data);
            write(name, &data);
        }
        write(TEMPLATE_JSON, template("file", "b").as_bytes());
        assert!(accepted("1.2.3"));
        assert!(!accepted("1.2.4"));

        let mut library = executable();
        library[0xf8] = 1;
        sign(&mut library);
        for (name, tampered) in [
            ("library.dll", library),
            ("resources/app.asar", b"evil".to_vec()),
            (TEMPLATE_JSON, template("evil", "b").into_bytes()),
        ] {
            let original = fs::read(root.join(name)).unwrap();
            write(name, &tampered);
            assert!(!accepted("1.2.3"), "{name}");
            write(name, &original);
        }
        write("extra.js", b"");
        assert!(!accepted("1.2.3"));
        fs::remove_dir_all(&root).unwrap();
    }
}
