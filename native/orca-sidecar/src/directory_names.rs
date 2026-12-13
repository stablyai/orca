use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::Path;
use std::process::ExitCode;

fn listing(path: &Path, limit: usize, recursive: bool) -> io::Result<Option<Vec<(usize, String)>>> {
    let mut result = Vec::new();
    let mut directories = vec![(0, path.to_owned())];
    while let Some((parent, directory)) = directories.pop() {
        if !fs::symlink_metadata(&directory)?.is_dir() {
            return Err(io::ErrorKind::NotADirectory.into());
        }
        for entry in fs::read_dir(&directory)? {
            let entry = entry?;
            if result.len() == limit {
                return Ok(None);
            }
            let Ok(name) = entry.file_name().into_string() else {
                return Ok(None);
            };
            result.push((parent, name));
            if recursive && entry.file_type()?.is_dir() {
                directories.push((result.len(), entry.path()));
            }
        }
    }
    Ok(Some(result))
}

pub fn run(mut args: impl Iterator<Item = OsString>) -> ExitCode {
    let limit = args.next().and_then(|v| v.to_str()?.parse::<usize>().ok());
    let path = args.next();
    let recursive = match args.next().as_deref().and_then(|s| s.to_str()) {
        Some("tree") => true,
        Some("directory") => false,
        _ => return ExitCode::FAILURE,
    };
    let (Some(limit @ 0..=100_000), Some(path), None) = (limit, path, args.next()) else {
        return ExitCode::FAILURE;
    };
    // The calling worker can retire while a filesystem syscall is blocked.
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(30));
        std::process::exit(1);
    });
    match listing(Path::new(&path), limit, recursive) {
        Ok(result) => match serde_json::to_writer(io::stdout().lock(), &result) {
            Ok(()) => ExitCode::SUCCESS,
            Err(_) => ExitCode::FAILURE,
        },
        Err(err) => {
            eprintln!("{err}");
            ExitCode::from(match err.kind() {
                io::ErrorKind::NotFound => 2,
                io::ErrorKind::PermissionDenied => 3,
                io::ErrorKind::NotADirectory => 4,
                _ => 1,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn applies_one_budget_across_nested_directories() -> io::Result<()> {
        let path =
            std::env::temp_dir().join(format!("orca-directory-names-{}", std::process::id()));
        fs::create_dir(&path)?;
        let sub = path.join("sub");
        fs::create_dir(&sub)?;
        fs::write(sub.join("entry"), b"")?;
        let shallow = listing(&path, 1, false);
        let overflow = listing(&path, 1, true);
        let exact = listing(&path, 2, true);
        fs::remove_dir_all(path)?;
        assert_eq!(shallow?, Some(vec![(0, "sub".into())]));
        assert_eq!(overflow?, None);
        assert_eq!(exact?, Some(vec![(0, "sub".into()), (1, "entry".into())]));
        Ok(())
    }
}
