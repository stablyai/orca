#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
mod portable_application;
#[cfg(windows)]
mod portable_authenticode;
#[cfg(windows)]
mod portable_processes;
#[cfg(windows)]
mod portable_seal;

#[cfg(windows)]
fn main() {
    std::process::exit(launcher::run());
}

#[cfg(not(windows))]
fn main() {}

#[cfg(windows)]
mod launcher {
    use crate::portable_application::{at, is_version, Failure, Outcome, Portable};
    use crate::portable_processes::wait_for_exit;
    use crate::portable_seal::seal;
    use std::env;
    use std::ffi::{c_void, OsStr, OsString};
    use std::fs;
    use std::io::Write;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::process::{Command, Stdio};

    const MB_YESNO: u32 = 0x04;
    const MB_ICONERROR: u32 = 0x10;
    const MB_ICONWARNING: u32 = 0x30;
    const IDYES: i32 = 6;

    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(window: *mut c_void, text: *const u16, title: *const u16, kind: u32) -> i32;
    }

    pub fn run() -> i32 {
        let Some(root) = env::current_exe()
            .ok()
            .and_then(|path| Some(path.parent()?.to_owned()))
        else {
            return 1;
        };
        let portable = Portable::new(root);
        let args: Vec<OsString> = env::args_os().skip(1).collect();
        let mode = args.first().and_then(|arg| arg.to_str()).unwrap_or("");
        let quiet = env::var_os("ORCA_BACKGROUND_LAUNCH").is_some_and(|value| value == "1")
            || matches!(mode, "--inspect" | "--stage" | "--recover" | "--seal");
        // `execute` has released the lock by now, so a waiting dialog blocks nothing.
        let Err(failure) = execute(&portable, mode, &args, quiet) else {
            return 0;
        };
        let message = failure.to_string();
        let log = portable.log();
        let _ = fs::write(&log, &message);
        let _ = writeln!(std::io::stderr(), "{message}");
        if !quiet {
            show(&format!("{message}\n\n{}", log.display()), MB_ICONERROR);
        }
        1
    }

    fn execute(portable: &Portable, mode: &str, args: &[OsString], quiet: bool) -> Outcome<()> {
        match mode {
            "--apply" => apply(portable, args),
            "--recover" => {
                let _lock = portable.lock()?;
                portable.recover(true).map(|_| ())
            }
            "--rollback" => {
                let _lock = portable.lock()?;
                if !portable.recover(true)? {
                    portable.rollback()?;
                }
                Ok(())
            }
            "--inspect" => {
                let _lock = portable.lock()?;
                let version = portable.inspect()?;
                let _ = writeln!(std::io::stdout(), "{version}");
                Ok(())
            }
            // Release builds only: --seal <unpacked application> <version>, before signing.
            "--seal" => {
                let version = version_argument(args, 2)?;
                Ok(seal(Path::new(&args[1]), version)?)
            }
            "--stage" => {
                let version = version_argument(args, 1)?;
                let _lock = portable.lock()?;
                portable.stage(version)
            }
            _ => {
                let _lock = portable.lock()?;
                let replace = !quiet && portable.is_damaged()? && confirm_restore();
                portable.recover(replace)?;
                launch(portable, args)
            }
        }
    }

    // --apply <pid> <version> <restart|stop> [application arguments]
    fn apply(portable: &Portable, args: &[OsString]) -> Outcome<()> {
        let id = args
            .get(1)
            .and_then(|arg| arg.to_str()?.parse().ok())
            .ok_or_else(|| Failure::Other("Invalid process id.".into()))?;
        let version = version_argument(args, 2)?;
        let restart = args.get(3).is_some_and(|arg| arg == "restart");
        if !wait_for_exit(id, 60_000).map_err(at(&portable.app))? {
            return Err(Failure::Other(
                "Orca has not closed. Update cancelled.".into(),
            ));
        }
        let _lock = portable.lock()?;
        portable.recover(false)?;
        let promoted = portable.promote(version);
        // The previous version is back in place when the update failed.
        let launched = if restart {
            launch(portable, &args[4..])
        } else {
            Ok(())
        };
        promoted.and(launched)
    }

    fn version_argument(args: &[OsString], index: usize) -> Outcome<&str> {
        args.get(index)
            .and_then(|arg| arg.to_str())
            .filter(|text| is_version(text))
            .ok_or_else(|| Failure::Other("Invalid portable version.".into()))
    }

    fn launch(portable: &Portable, args: &[OsString]) -> Outcome<()> {
        let executable = portable.app.join("Orca.exe");
        let mut command = Command::new(&executable);
        let custom_data = args.iter().any(|arg| {
            let arg = arg.to_string_lossy();
            arg == "--user-data-dir" || arg.starts_with("--user-data-dir=")
        });
        if !custom_data {
            let data = portable.root.join("data");
            fs::create_dir_all(&data).map_err(at(&data))?;
            let mut option = OsString::from("--user-data-dir=");
            option.push(&data);
            command.arg(option);
        }
        command
            .args(args)
            .current_dir(&portable.app)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(at(&executable))
    }

    fn confirm_restore() -> bool {
        let text = "This copy of Orca is incomplete. Restore the previous version?\n\
            Your data stays in place, but an older version may not read newer data. \
            Back up the data folder first.";
        show(text, MB_YESNO | MB_ICONWARNING) == IDYES
    }

    fn show(text: &str, kind: u32) -> i32 {
        let text = wide(text);
        let title = wide("Orca");
        // SAFETY: both strings are terminated and outlive the call.
        unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), kind) }
    }

    fn wide(value: &str) -> Vec<u16> {
        OsStr::new(value)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }
}
