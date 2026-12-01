#![cfg(windows)]

use portable_pty::{native_pty_system, Child, CommandBuilder, ExitStatus, PtySize};
use std::env;
use std::ffi::OsString;
use std::fs;
use std::io::{self, Read, Write};
use std::path::PathBuf;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
use uuid::Uuid;

struct Fixture(PathBuf);

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct RunningChild(Box<dyn Child + Send + Sync>);

impl Drop for RunningChild {
    fn drop(&mut self) {
        if !matches!(self.0.try_wait(), Ok(Some(_))) {
            let _ = self.0.kill();
            let _ = wait_for_exit(self.0.as_mut(), Duration::from_secs(5));
        }
    }
}

fn wait_for_exit(child: &mut dyn Child, timeout: Duration) -> io::Result<Option<ExitStatus>> {
    let deadline = Instant::now() + timeout;
    loop {
        let status = child.try_wait()?;
        if status.is_some() || Instant::now() >= deadline {
            return Ok(status);
        }
        thread::sleep(Duration::from_millis(20));
    }
}

fn drain_output(mut reader: impl Read, mut writer: impl Write) -> io::Result<Vec<u8>> {
    let mut output = Vec::new();
    let mut buffer = [0; 1024];
    let mut tail = [0; 4];
    loop {
        let len = match reader.read(&mut buffer) {
            Ok(0) => return Ok(output),
            Ok(len) => len,
            Err(error) if error.kind() == io::ErrorKind::BrokenPipe => return Ok(output),
            Err(error) => return Err(error),
        };
        for &byte in &buffer[..len] {
            tail.rotate_left(1);
            tail[3] = byte;
            // ConPTY inherits cursor position and can wait for the terminal's reply.
            if &tail == b"\x1b[6n" {
                writer.write_all(b"\x1b[1;1R")?;
            } else if &tail == b"\x1b[0c" || &tail[1..] == b"\x1b[c" {
                writer.write_all(b"\x1b[?1;2c")?;
            }
        }
        output.extend_from_slice(&buffer[..len]);
    }
}

fn run(label: &str, cmd: CommandBuilder) -> (u32, String) {
    let pair = native_pty_system().openpty(PtySize::default()).unwrap();
    let reader = pair.master.try_clone_reader().unwrap();
    let writer = pair.master.take_writer().unwrap();
    let (tx, rx) = mpsc::channel();
    let drain = thread::spawn(move || {
        let _ = tx.send(drain_output(reader, writer));
    });
    let mut child = RunningChild(pair.slave.spawn_command(cmd).unwrap());
    assert!(child.0.process_id().is_some());

    let status = wait_for_exit(child.0.as_mut(), Duration::from_secs(20)).unwrap();
    if let Some(status) = &status {
        assert_eq!(child.0.wait().unwrap().exit_code(), status.exit_code());
    }
    drop(child);
    drop(pair);
    let bytes = rx
        .recv_timeout(Duration::from_secs(20))
        .unwrap_or_else(|error| panic!("{label}: ConPTY output did not close: {error}"))
        .unwrap_or_else(|error| panic!("{label}: ConPTY output failed: {error}"));
    drain.join().unwrap();
    let output = String::from_utf8_lossy(&bytes).into_owned();
    let status = status.unwrap_or_else(|| panic!("{label}: ConPTY child timed out: {output:?}"));
    (status.exit_code(), output)
}

fn assert_output(label: &str, cmd: CommandBuilder, code: u32, markers: &[&str]) {
    let (exit_code, output) = run(label, cmd);
    assert_eq!(exit_code, code, "{label}: ConPTY output: {output:?}");
    for marker in markers {
        assert!(output.contains(marker), "{label}: ConPTY output: {output:?}");
    }
}

#[test]
fn conpty_preserves_raw_command_tail_and_ordinary_argv() {
    let fixture = Fixture(env::temp_dir().join(format!("orca-raw-tail-{}", Uuid::new_v4())));
    let nested = fixture.0.join("nested folder");
    fs::create_dir_all(&nested).unwrap();
    fs::write(fixture.0.join("雪.txt"), "").unwrap();
    fs::write(
        nested.join("shim café.cmd"),
        concat!(
            "@echo off\r\n",
            "if not \"%~1\"==\"two words\" exit /b 91\r\n",
            "if not exist \"%~2\" exit /b 92\r\n",
            "if not \"%ORCA_RAW_TAIL_TEST%\"==\"inherited value\" exit /b 93\r\n",
            "if not \"%~3\"==\"&|^\" exit /b 94\r\n",
            "echo ORCA_RAW_TAIL_OK\r\n",
            "exit /b 37\r\n",
        ),
    )
    .unwrap();

    let comspec = PathBuf::from(env::var_os("ComSpec").expect("Windows ComSpec"));
    assert!(comspec.is_absolute() && comspec.is_file());
    let mut shell = CommandBuilder::new(&comspec);
    shell.args(["/d", "/s", "/c"]);
    shell.cwd(&fixture.0);
    shell.env("ORCA_RAW_TAIL_TEST", "inherited value");

    let mut shim = shell.clone();
    shim.raw_arg(r#"""nested folder\shim café.cmd" "two words" "雪.txt" "&|^"""#);
    assert_output("raw shim", shim, 37, &["ORCA_RAW_TAIL_OK"]);

    let mut operators = shell.clone();
    operators.raw_arg(r"echo ORCA_PIPE_OK|findstr.exe /l ORCA_PIPE_OK && echo ORCA_META^&OK");
    assert_output("raw operators", operators, 0, &["ORCA_PIPE_OK", "ORCA_META&OK"]);

    let mut invalid = shell.clone();
    invalid.raw_arg("exit /b 0\0ignored");
    let pair = native_pty_system().openpty(PtySize::default()).unwrap();
    let result = pair.slave.spawn_command(invalid).map(RunningChild);
    assert!(matches!(result, Err(error) if error.to_string().contains("NUL")));
    drop(pair);

    let findstr = comspec.with_file_name("findstr.exe");
    fs::write(fixture.0.join("input file.txt"), "ORCA_ARRAY spaced\r\n").unwrap();
    let mut array = CommandBuilder::from_argv(vec![
        findstr.into_os_string(),
        OsString::from("/l"),
        OsString::from("ORCA_ARRAY"),
        OsString::from("input file.txt"),
    ]);
    array.cwd(&fixture.0);
    assert_output("ordinary argv", array, 0, &["ORCA_ARRAY spaced"]);

    shell.arg("echo ORCA_SHELL_OK");
    assert_output("ordinary shell", shell.clone(), 0, &["ORCA_SHELL_OK"]);
    shell.raw_arg("");
    assert_output("empty raw tail", shell, 0, &["ORCA_SHELL_OK"]);
}
