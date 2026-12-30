use crate::portable_authenticode::verify_application;
use crate::portable_processes::{running_from, stop_crash_handlers};
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::thread::sleep;
use std::time::{Duration, Instant};

const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
const ERROR_SHARING_VIOLATION: i32 = 32;

pub enum Failure {
    /// Files are missing or malformed. Locked or unreadable files are `Other`, never damage.
    Incomplete(PathBuf),
    Other(String),
}

impl fmt::Display for Failure {
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::Incomplete(path) => {
                write!(
                    formatter,
                    "Incomplete portable application: {}",
                    path.display()
                )
            }
            Self::Other(message) => formatter.write_str(message),
        }
    }
}

impl From<String> for Failure {
    fn from(message: String) -> Self {
        Self::Other(message)
    }
}

pub type Outcome<T> = Result<T, Failure>;

pub fn at(path: &Path) -> impl FnOnce(io::Error) -> Failure + '_ {
    move |error| Failure::Other(format!("{}: {error}", path.display()))
}

/// A portable folder. The directory names under `.portable` are the commit record of an update.
pub struct Portable {
    pub root: PathBuf,
    pub app: PathBuf,
    work: PathBuf,
    /// Unpacked by the application, not yet verified.
    staging: PathBuf,
    next: PathBuf,
    previous: PathBuf,
    swap: PathBuf,
    broken: PathBuf,
}

impl Portable {
    pub fn new(root: PathBuf) -> Self {
        let work = root.join(".portable");
        Self {
            app: root.join("app"),
            staging: work.join("staging"),
            next: work.join("next"),
            previous: work.join("previous"),
            swap: work.join("swap"),
            broken: work.join("broken"),
            work,
            root,
        }
    }

    pub fn log(&self) -> PathBuf {
        self.work.join("last-error.txt")
    }

    pub fn lock(&self) -> Outcome<File> {
        fs::create_dir_all(&self.work).map_err(at(&self.work))?;
        require_plain_directory(&self.work)?;
        let path = self.work.join("update.lock");
        let started = Instant::now();
        loop {
            let opened = OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .share_mode(0)
                .open(&path);
            match opened {
                Err(error)
                    if error.raw_os_error() == Some(ERROR_SHARING_VIOLATION)
                        && started.elapsed() < Duration::from_secs(10) =>
                {
                    sleep(Duration::from_millis(150));
                }
                Err(error) if error.raw_os_error() == Some(ERROR_SHARING_VIOLATION) => {
                    return Err(Failure::Other(
                        "Orca is finishing an update. Try again in a moment.".into(),
                    ));
                }
                other => return other.map_err(at(&path)),
            }
        }
    }

    /// The application is damaged and a backup can replace it.
    pub fn is_damaged(&self) -> Outcome<bool> {
        Ok(exists(&self.app)?
            && !is_usable(&self.app)?
            && (is_usable(&self.swap)? || is_usable(&self.previous)?))
    }

    /// Finishes or undoes an interrupted swap.
    /// Returns true when an older version replaced the application.
    pub fn recover(&self, replace_damaged: bool) -> Outcome<bool> {
        let mut restored = false;
        if replace_damaged && self.is_damaged()? {
            self.require_closed(Duration::ZERO)?;
            remove_tree(&self.broken)?;
            rename(&self.app, &self.broken)?;
            restored = true;
        }
        if !exists(&self.app)? {
            let use_swap = is_usable(&self.swap)?;
            let backup = if use_swap { &self.swap } else { &self.previous };
            read_version(backup)?;
            rename(backup, &self.app)?;
            restored |= !use_swap;
        }
        read_version(&self.app)?;
        // A busy backup must not block a working application; the next run retries.
        let _ = self.keep_swap();
        Ok(restored)
    }

    // Swap holds the newer backup, so it replaces Previous once the application is in place.
    fn keep_swap(&self) -> Outcome<()> {
        if !exists(&self.swap)? {
            return Ok(());
        }
        if is_usable(&self.swap)? {
            remove_tree(&self.previous)?;
            rename(&self.swap, &self.previous)
        } else if exists(&self.broken)? {
            // Broken may hold the application that was just replaced; keep that one.
            remove_tree(&self.swap)
        } else {
            rename(&self.swap, &self.broken)
        }
    }

    pub fn inspect(&self) -> Outcome<String> {
        let version = read_version(&self.app)?;
        verify_application(&self.app, &version)?;
        Ok(version)
    }

    /// Accepts the tree the application unpacked, so an unfinished download never becomes `next`.
    pub fn stage(&self, version: &str) -> Outcome<()> {
        self.verify(&self.staging, version)?;
        remove_tree(&self.next)?;
        rename(&self.staging, &self.next)
    }

    pub fn promote(&self, version: &str) -> Outcome<()> {
        self.verify(&self.next, version)?;
        self.require_closed(Duration::from_secs(20))?;
        self.replace_app(&self.next)
    }

    pub fn rollback(&self) -> Outcome<()> {
        read_version(&self.previous)?;
        self.require_closed(Duration::ZERO)?;
        self.replace_app(&self.previous)
    }

    fn verify(&self, directory: &Path, version: &str) -> Outcome<()> {
        let found = read_version(directory)?;
        if found != version {
            return Err(Failure::Other(format!(
                "Expected Orca {version}, but the package holds {found}."
            )));
        }
        Ok(verify_application(directory, version)?)
    }

    fn replace_app(&self, replacement: &Path) -> Outcome<()> {
        if exists(&self.swap)? {
            return Err(Failure::Other(
                "A backup in .portable is still in use. Close the programs using it and retry."
                    .into(),
            ));
        }
        rename(&self.app, &self.swap)?;
        let moved = rename(replacement, &self.app);
        let recovered = self.recover(false);
        moved.and(recovered.map(|_| ()))
    }

    // Terminal hosts and command-line children can outlive the main process and keep `app` busy.
    fn require_closed(&self, patience: Duration) -> Outcome<()> {
        let started = Instant::now();
        loop {
            let running = running_from(&self.app).map_err(at(&self.app))?;
            if running.is_empty() {
                break;
            }
            stop_crash_handlers(&running);
            let running = running_from(&self.app).map_err(at(&self.app))?;
            if running.is_empty() {
                break;
            }
            if started.elapsed() >= patience {
                let names: Vec<_> = running.iter().map(|process| process.label()).collect();
                return Err(Failure::Other(format!(
                    "Close this copy of Orca and retry. Still running: {}",
                    names.join(", ")
                )));
            }
            sleep(Duration::from_millis(500));
        }
        let executable = self.app.join("Orca.exe");
        match OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&executable)
        {
            Err(error) if error.kind() != ErrorKind::NotFound => Err(at(&executable)(error)),
            _ => Ok(()),
        }
    }
}

fn read_version(directory: &Path) -> Outcome<String> {
    let incomplete = || Failure::Incomplete(directory.to_owned());
    let classify = |path: &Path, error: io::Error| match error.kind() {
        ErrorKind::NotFound | ErrorKind::NotADirectory | ErrorKind::InvalidData => incomplete(),
        _ => at(path)(error),
    };
    if !exists(directory)? {
        return Err(incomplete());
    }
    require_plain_directory(directory)?;
    for name in [r"Orca.exe", r"resources\app.asar"] {
        let path = directory.join(name);
        if fs::metadata(&path)
            .map_err(|error| classify(&path, error))?
            .is_dir()
        {
            return Err(incomplete());
        }
    }
    let read = |name: &str| {
        let path = directory.join(name);
        fs::read_to_string(&path).map_err(|error| classify(&path, error))
    };
    let version = read("portable-version.txt")?.trim().to_owned();
    if read(r"resources\package-type")?.trim() != "portable" || !is_version(&version) {
        return Err(incomplete());
    }
    Ok(version)
}

fn is_usable(directory: &Path) -> Outcome<bool> {
    match read_version(directory) {
        Ok(_) => Ok(true),
        Err(Failure::Incomplete(_)) => Ok(false),
        Err(error) => Err(error),
    }
}

// 1.2.3, 1.2.3-rc.4, or 1.2.3-rc.4.<identifier> (matching release-cut.yml's version_suffix grammar).
pub fn is_version(text: &str) -> bool {
    let number = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    let valid_suffix = |suffix: &str| {
        if suffix.is_empty() || !suffix.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
            return false;
        }
        if suffix.bytes().all(|byte| byte.is_ascii_digit()) {
            return suffix == "0" || !suffix.starts_with('0');
        }
        true
    };
    let (base, prerelease) = match text.split_once("-rc.") {
        Some((base, rest)) => (base, Some(rest)),
        None => (text, None),
    };
    let prerelease_ok = match prerelease {
        None => true,
        Some(rest) => match rest.split_once('.') {
            Some((rc, suffix)) => number(rc) && valid_suffix(suffix),
            None => number(rest),
        },
    };
    base.split('.').count() == 3 && base.split('.').all(number) && prerelease_ok
}

fn exists(path: &Path) -> Outcome<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(at(path)(error)),
    }
}

fn require_plain_directory(path: &Path) -> Outcome<()> {
    let metadata = fs::symlink_metadata(path).map_err(at(path))?;
    if metadata.is_dir() && metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
        Ok(())
    } else {
        Err(Failure::Other(format!(
            "Expected a regular directory: {}",
            path.display()
        )))
    }
}

fn remove_tree(path: &Path) -> Outcome<()> {
    if !exists(path)? {
        return Ok(());
    }
    require_plain_directory(path)?;
    fs::remove_dir_all(path).map_err(at(path))
}

// Antivirus and indexers hold new files briefly.
fn rename(from: &Path, to: &Path) -> Outcome<()> {
    for _ in 0..20 {
        if fs::rename(from, to).is_ok() {
            return Ok(());
        }
        sleep(Duration::from_millis(150));
    }
    fs::rename(from, to).map_err(at(from))
}

#[cfg(test)]
mod tests {
    use super::is_version;

    #[test]
    fn accepts_stable_rc_and_release_workflow_suffixes() {
        for version in [
            "1.4.229",
            "1.4.229-rc.0",
            "1.4.229-rc.4",
            "1.4.229-rc.4.perf",
            "1.4.229-rc.4.foo",
            "1.4.229-rc.4.0",
            "1.4.229-rc.4.1",
            "1.4.229-rc.4.12",
            "1.4.229-rc.4.01a",
            "1.4.229-rc.4.canary2",
        ] {
            assert!(is_version(version), "expected valid version: {version}");
        }
    }

    #[test]
    fn rejects_invalid_versions_and_leading_zero_numeric_suffixes() {
        for version in [
            "1.4",
            "1.4.229.1",
            "1.4.229-rc.",
            "1.4.229-rc.4.",
            "1.4.229-rc.4.01",
            "1.4.229-rc.4.00",
            "1.4.229-rc.4.foo-bar",
            "1.4.229-rc.4.perf.extra",
            "1.4.229-beta.1",
        ] {
            assert!(!is_version(version), "expected invalid version: {version}");
        }
    }
}
