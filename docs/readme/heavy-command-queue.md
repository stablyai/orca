# Heavy commands on one host

Orca shares a command queue across this user's profiles, chats, terminals and projects on the same execution host. Agents can continue reasoning and running light commands while tests, builds, typechecks, lint, installs and emulator commands wait for resources.

On hosts with less than 24 GiB of memory the default is one heavy command; larger hosts allow two. Admission also checks available memory, memory pressure and free space on the system volume, reserving additional memory headroom and requiring a fresh resource check after a recent command starts before admitting another concurrent command. The default disk reserve is 40 GiB. An unavailable or stale resource sample makes a command wait, rather than reporting zero pressure or starting it without a check.

## See and control work

The resource popover shows occupied slots, queued commands and their positions. Settings → Terminal → Advanced → Heavy commands edits the selected host's concurrency, memory and disk reserves, worker defaults and Node heap default. These settings belong to that host and are shared between its profiles.

Queued commands print their position and waiting reason on stderr. After an idle period, a command can briefly wait for a fresh host resource check. The host watches the queue and checks for missed arrivals every five seconds while idle. The idle check reads the queue without collecting resource metrics. A missing or stale sample still blocks admission. If the wait persists, run `orca work status --json` on the execution host to request a fresh sample and inspect the queue. Ctrl+C cancels a waiting command. The queue also offers Cancel and Run outside queue. Release slot lets a running watch task or emulator continue outside the queue; it does not stop that process. Disabling the queue admits waiting commands without the resource gate.

`orca work status --json` reads the selected host's queue. For a custom command on the computer where the CLI runs:

```sh
orca work run -- ./scripts/qualify-project
```

`work run` forwards arguments and stdio without interpreting them as shell text. It does not move the command to a selected remote server. Run it on that server to queue work there. Orca must be running on the execution host to initialize the queue and refresh resource samples; a stopped runtime leaves heavy commands waiting once the last sample becomes stale.

## Managed commands

New Orca chat and terminal processes receive PATH wrappers for installed package managers, Node/Python test runners, compilers, lint tools, Cargo, Gradle, Xcode and external Android emulator commands. The classifier recognizes package scripts such as `test:*`, `build:*`, `tc:*`, `typecheck:*` and `lint:*`, and nested invocations such as `pnpm exec vitest` or `python -m pytest`. Ordinary Node/Python scripts and queries whose first argument is a version/help flag pass through. A later help flag, such as in `vitest run --help`, can still require admission. Wrappers resolve the executable from the current PATH after shell profiles load, excluding managed wrapper directories.

Make and GNU Make dry runs (`-n`, `--dry-run`, `--just-print`, `--recon`) and a standalone `help` target skip admission. A mixed invocation such as `make help test` still queues. This classification estimates load. Makefiles can still run commands during expansion or recursively during a dry run.

An admitted package script shares its reservation with nested runners, avoiding a second-slot deadlock. Recognized runners receive worker defaults: two workers on a typical development host, Cargo/CMake/Make parallelism, Gradle/Xcode jobs and a 4 GiB Node heap default on hosts with 16 GiB or more of memory (2 GiB on 8 GiB hosts). Explicit command flags or environment values take precedence. Pytest's automatic xdist worker count is bounded without enabling xdist or requiring the plugin. These changes apply to the command's children, not Electron or the agent itself.

This is cooperative command admission, not an operating-system process or memory sandbox. Custom script names, absolute executables, project-local native launchers, an absolute `JAVA_HOME/bin/java` inside `./gradlew`, user-replaced PATH entries and children that intentionally detach can bypass the wrappers. Use `work run` for those custom entrypoints. Existing terminals acquire wrappers when relaunched. Resident emulators and other background applications still affect the next host resource sample; an external emulator command retains its slot until it exits or the user releases the slot.

## Hosts and compatibility

macOS uses existing available-memory collection plus kernel VM pressure, falling back to compressor and swap counters only when kernel VM pressure is unavailable. Linux uses `/proc` memory and swap data, with process/container memory constraints where the runtime provides them. Windows uses Electron's memory/commit collection or a small native CLI probe on a headless host, without PowerShell. Missing supplemental counters stay unavailable. On Windows, missing commit headroom blocks admission even when physical-memory collection succeeds. Probes run on the execution host, outside an agent's sandbox.

Native Windows wrappers reuse Orca's native CLI launcher and preserve argv without a `%*` batch-file round trip. POSIX and PowerShell startup restore the managed directory after profiles load. Windows wrappers are not inserted into a WSL guest: a Linux runtime owns its own Linux queue. SSH and paired desktop clients use the execution host's capability and settings, with no requirement to update client and server together. Hosts whose runtime lacks SQLite retain the previous launch behavior and do not advertise this capability. Folder workspaces need no Git repository.

Mobile-started agents inherit admission on their execution host and show the same command output. The initial settings editor and queue controls are in the desktop interface; the owner-only host RPC is available to an updated client. Shared-workspace viewers cannot read or modify the host queue.

## Persistence and cost

If a stable machine identity is unavailable, saved policy stays in the private machine-local queue directory and may reset when that temporary directory is removed. A queue initialization error is logged and heavy commands report that error; it does not block terminal or agent startup.

The bounded queue uses Orca's existing SQLite wrapper in a private, machine-local directory beside the terminal ledger. FIFO slot reservation uses a short immediate transaction. No child process or memory probe runs while that lock is held. Helpers hold their reservation until the foreground child exits; live reservations do not expire on a wall-clock lease. Proven dead owners are removed, with surviving direct children retained using their process identity. A starting reservation whose wrapper died before recording its child PID remains reserved: Orca cannot prove whether a child started. Use Release slot after checking that terminal to proceed explicitly. Nested reservation tokens are not included in public queue status.

Resource probes share a five-second sampling claim across profiles and run while commands wait, plus one initial host preparation sample. Database changes wake the host monitor. It checks active jobs every two seconds, stops its timer when the queue is idle, and backs off on failures. SQLite transactions and process-identity probes run on an existing managed worker transport; main and CLI event loops exchange asynchronous requests. Worker helpers retire after an idle minute. Open queue views refresh every two seconds while active and every fifteen seconds while idle, and stop polling when unmounted. The database does not store command histories or full argument lists. Persistent policy uses atomic replacement and a revision check, so a stale settings editor cannot overwrite a newer setting.

A revert stops adding wrappers to new launches. Existing wrapped terminals should be relaunched before removing the runtime they reference. The saved host policy and empty queue database can remain; their schema is versioned and contains no project files.
