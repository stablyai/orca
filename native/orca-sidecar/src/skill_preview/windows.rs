use super::{io, File, Kind};
use std::mem::{offset_of, size_of};
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::ptr::null_mut;
use windows_sys::{
    Wdk::{
        Foundation::OBJECT_ATTRIBUTES,
        Storage::FileSystem::{
            NtOpenFile, FILE_DIRECTORY_FILE, FILE_NON_DIRECTORY_FILE, FILE_OPEN_REPARSE_POINT,
            FILE_SYNCHRONOUS_IO_NONALERT,
        },
    },
    Win32::{
        Foundation::{ERROR_NO_MORE_FILES, OBJ_DONT_REPARSE, UNICODE_STRING},
        Storage::FileSystem::{
            FileFullDirectoryInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
            QueryDosDeviceW, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY,
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_FULL_DIR_INFO, FILE_LIST_DIRECTORY,
            FILE_READ_ATTRIBUTES, FILE_READ_DATA, FILE_SHARE_DELETE, FILE_SHARE_READ,
            FILE_SHARE_WRITE, FILE_TRAVERSE, SYNCHRONIZE,
        },
        System::IO::IO_STATUS_BLOCK,
    },
};

const DENIED: io::ErrorKind = io::ErrorKind::PermissionDenied;

fn local_volume(target: &str) -> bool {
    target
        .strip_prefix(r"\Device\HarddiskVolume")
        .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()))
}

// Query the DOS namespace without opening a share. Use the resolved device, never the drive alias.
fn drive_root(letter: u8) -> io::Result<String> {
    let drive = [letter.to_ascii_uppercase() as u16, b':' as u16, 0];
    let mut buffer = [0u16; 1024];
    // SAFETY: drive is NUL terminated and buffer has the declared capacity in wide characters.
    let n = unsafe { QueryDosDeviceW(drive.as_ptr(), buffer.as_mut_ptr(), buffer.len() as u32) };
    let end = buffer[..n as usize]
        .iter()
        .position(|&c| c == 0)
        .ok_or(DENIED)?;
    let target = String::from_utf16(&buffer[..end]).map_err(|_| DENIED)?;
    if !local_volume(&target) {
        return Err(DENIED.into());
    }
    Ok(format!("{target}\\"))
}

fn open_at(parent: Option<&File>, name: &str, directory: bool, access: u32) -> io::Result<File> {
    if parent.is_some()
        && (matches!(name, "" | "." | "..") || name.contains(['\\', '/', ':', '\0']))
    {
        return Err(DENIED.into());
    }
    let mut wide: Vec<u16> = name.encode_utf16().collect();
    let bytes = u16::try_from(wide.len() * 2).map_err(|_| DENIED)?;
    let object = UNICODE_STRING {
        Length: bytes,
        MaximumLength: bytes,
        Buffer: wide.as_mut_ptr(),
    };
    let attributes = OBJECT_ATTRIBUTES {
        Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: parent.map_or(null_mut(), AsRawHandle::as_raw_handle),
        ObjectName: &object,
        Attributes: OBJ_DONT_REPARSE,
        ..Default::default()
    };
    let mut handle = null_mut();
    let mut status = IO_STATUS_BLOCK::default();
    let kind = if directory {
        FILE_DIRECTORY_FILE
    } else {
        FILE_NON_DIRECTORY_FILE
    };
    // SAFETY: the parent, counted name and output slots live through this synchronous open.
    let result = unsafe {
        NtOpenFile(
            &mut handle,
            access | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
            &attributes,
            &mut status,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            kind | FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
        )
    };
    if result != 0 || handle.is_null() {
        return Err(DENIED.into());
    }
    // SAFETY: NtOpenFile returned an owned handle; File closes it on every exit.
    let file = unsafe { File::from_raw_handle(handle) };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file owns the handle and info is a writable output struct.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (!directory && info.nNumberOfLinks != 1)
    {
        return Err(DENIED.into());
    }
    Ok(file)
}

pub(super) fn pin_root(path: &str) -> io::Result<File> {
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    let bytes = path.as_bytes();
    if bytes.len() < 4 || !bytes[0].is_ascii_alphabetic() || &bytes[1..3] != b":\\" {
        return Err(DENIED.into());
    }
    let mut dir = open_at(None, &drive_root(bytes[0])?, true, FILE_TRAVERSE)?;
    let mut parts = path[3..].split('\\').peekable();
    while let Some(part) = parts.next() {
        let access = if parts.peek().is_some() {
            FILE_TRAVERSE
        } else {
            FILE_LIST_DIRECTORY | FILE_TRAVERSE
        };
        dir = open_at(Some(&dir), part, true, access)?;
    }
    Ok(dir)
}

pub(super) fn child(dir: &File, name: &str) -> io::Result<File> {
    open_at(Some(dir), name, true, FILE_LIST_DIRECTORY | FILE_TRAVERSE)
}

pub(super) fn open_file(dir: &File, name: &str) -> io::Result<File> {
    open_at(Some(dir), name, false, FILE_READ_DATA)
}

fn classify(attrs: u32) -> Kind {
    if attrs & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        Kind::Skip
    } else if attrs & FILE_ATTRIBUTE_DIRECTORY != 0 {
        Kind::Directory
    } else {
        Kind::File
    }
}

pub(super) fn visit(dir: &File, mut emit: impl FnMut(&str, Kind) -> bool) -> io::Result<()> {
    let mut buffer = vec![0u64; 8192];
    loop {
        let capacity = std::mem::size_of_val(buffer.as_slice());
        // SAFETY: the aligned writable buffer stays alive for the synchronous directory query.
        let ok = unsafe {
            GetFileInformationByHandleEx(
                dir.as_raw_handle(),
                FileFullDirectoryInfo,
                buffer.as_mut_ptr().cast(),
                capacity as u32,
            )
        };
        if ok == 0 {
            let error = io::Error::last_os_error();
            return if error.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) {
                Ok(())
            } else {
                Err(error)
            };
        }
        // SAFETY: buffer is initialized and immutably borrowed until the next query.
        let mut data =
            unsafe { std::slice::from_raw_parts(buffer.as_ptr().cast::<u8>(), capacity) };
        loop {
            let invalid = io::ErrorKind::InvalidData;
            let start = offset_of!(FILE_FULL_DIR_INFO, FileName);
            if data.len() < start {
                return Err(invalid.into());
            }
            let field =
                |i: usize| u32::from_le_bytes([data[i], data[i + 1], data[i + 2], data[i + 3]]);
            let next = field(offset_of!(FILE_FULL_DIR_INFO, NextEntryOffset)) as usize;
            let attrs = field(offset_of!(FILE_FULL_DIR_INFO, FileAttributes));
            let len = field(offset_of!(FILE_FULL_DIR_INFO, FileNameLength)) as usize;
            let end = if next == 0 { data.len() } else { next };
            if end > data.len() || end < start || len > end - start || !len.is_multiple_of(2) {
                return Err(invalid.into());
            }
            let wide: Vec<_> = data[start..start + len]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|&c| u16::from_le_bytes(c))
                .collect();
            let keep_going = match String::from_utf16(&wide) {
                Ok(name) => emit(&name, classify(attrs)),
                Err(_) => emit("", Kind::Unknown),
            };
            if !keep_going {
                return Ok(());
            }
            if next == 0 {
                break;
            }
            data = &data[next..];
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_direct_local_volume_targets_are_supported() {
        assert!(local_volume(r"\Device\HarddiskVolume12"));
        for target in [
            r"\Device\Mup\wsl.localhost\Example",
            r"\Device\LanmanRedirector\;Z:123\wsl$\Example",
            r"\??\C:\alias",
            r"\Device\HarddiskVolume1\subfolder",
            "",
        ] {
            assert!(!local_volume(target));
        }
        for path in [
            r"\\wsl$\Example\demo",
            r"\\?\UNC\wsl.localhost\Example\demo",
            r"C:demo",
        ] {
            assert!(pin_root(path).is_err());
        }
        for attrs in [
            FILE_ATTRIBUTE_REPARSE_POINT,
            FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT,
        ] {
            assert!(matches!(classify(attrs), Kind::Skip));
        }
    }

    #[test]
    fn lists_and_reads_a_local_skill_by_handle() -> io::Result<()> {
        use super::super::{read_text, Preview, MAX_ENTRIES};
        use std::fs;
        let base = std::env::temp_dir()
            .canonicalize()?
            .join(format!("orca-local-{}", std::process::id()));
        fs::create_dir(&base)?;
        fs::create_dir(base.join("scripts"))?;
        fs::write(base.join("SKILL.md"), "# Demo")?;
        fs::write(base.join("scripts").join("检查.txt"), "example")?;
        let root = pin_root(base.to_str().unwrap())?;
        let mut result = Preview {
            files: vec!["SKILL.md".into()],
            content: None,
            limited: false,
        };
        let mut left = MAX_ENTRIES;
        result.list(&root, "", 1, &mut left)?;
        assert_eq!(result.files, ["SKILL.md", "scripts/检查.txt"]);
        assert_eq!(read_text(&root, "SKILL.md")?, "# Demo");
        assert_eq!(read_text(&root, "scripts/检查.txt")?, "example");
        drop(root);
        fs::remove_dir_all(base)
    }
}
