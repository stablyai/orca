# Java completion lifecycle benchmark

## System requirements

For the editor, install a full JDK and Eclipse JDT LS. Use JDK 25 and JDT LS 1.64.0 to reproduce the measured setup. Point JAVA_HOME at the JDK root and JDTLS_HOME at the unpacked directory containing plugins and the platform configuration. Restart Orca with those variables available. The launcher runs Java directly. It can also discover installations via PATH and common install directories.

Only the benchmark needs Git, Node 24, the repository's pinned pnpm dependencies and Python 3 with psutil. Homebrew is optional. Run the commands from the repository root in an activated Python virtual environment.

## Supported platforms

Local desktop targets include macOS and Linux on arm64 and x64, and Windows on x64 with drive-letter paths. The JDT LS distribution must include the matching Equinox configuration. The application keeps writable configuration and index data separate from the installation.

## Tested environments

- macOS arm64, Azul JDK 25.0.5.1, Homebrew JDT LS 1.64.0, Node 24.21.0. Real JVM and Electron editor.
- Debian Bookworm arm64 container, Azul JDK 25.0.5.1, Eclipse JDT LS 1.64.0, Node 24.24.0. Real JVM with no desktop UI.

## Known limitations

Windows paths and configuration selection have unit coverage. Native Windows and x64 execution remain unverified here. The Java editor integration workflow runs the checks below on macOS, Ubuntu and Windows when triggered. It does not launch Electron. SSH, WSL integration, UNC paths, Gradle and large multi-module builds are outside this evidence.

## Reproduce

Example paths for macOS or Linux

```sh
export JAVA_HOME="/path/to/jdk-25"
export JDTLS_HOME="/path/to/jdtls"
export PYTHON="$(command -v python)"
```

Example paths for Windows PowerShell

```powershell
$env:JAVA_HOME = 'C:\Java\jdk-25'
$env:JDTLS_HOME = 'C:\Java\Eclipse JDT LS'
$env:PYTHON = (Get-Command python).Source
```

On each platform, run

```sh
pnpm install --frozen-lockfile --ignore-scripts
node -e "process.chdir('node_modules/bun'); require(process.cwd() + '/install.js')"
node config/scripts/workspace-package-build/build-workspace-packages.mjs
python -m pip install psutil==7.2.2
node config/scripts/test-runtime/execution-policy/run-vitest.mjs run --config config/vitest.config.ts src/main/java-lsp --maxWorkers=2
pnpm exec tsx config/benchmarks/java-lsp/measure.ts > java-results.json
```

The disposable fixture imports a generated Maven project using the same JavaOwner and JavaSession classes as desktop IPC.

## What the script checks

1. A disabled owner and ten out-of-scope Git worktrees produce no semantic response and no Java child at the checkpoints. One linked worktree sits inside the selected directory.
2. The first authorized request starts a JVM. The first and 30 subsequent requests must offer the String method toUpperCase. The run also checks hover, diagnostics and automatic imports.
3. Select a second worktree and immediately request completion on the same relative path. Its receiver is a StringBuilder. The response must include append, the JVM PID must change and the previous tree must lose access.
4. Sample idle CPU over six seconds starting four seconds after the second completion. Verify that the process exits after inactivity. Repeat the completion, disable the owner and verify zero remaining direct JVM children.
5. Fail the run if the maximum observed concurrent JVM count differs from one.

## Reading the output

The benchmark uses a 12-second idle timer. The desktop default is five minutes. Both use the same cleanup path. The owner waits for the old child to close before spawning the next one. Requests already in flight defer idle cleanup. Each desktop process manages one owner.

Timing includes file checks, JSON-RPC and the language server. The first request uses a fresh index with potentially warm OS and Maven caches. The warm sample repeats identical input. Median and nearest-rank p95 exclude the first request. These measurements omit the renderer, Electron IPC and keystroke-to-paint latency.

The Python sampler uses psutil every 250 ms plus checkpoints. It counts direct children named java or java.exe. The RSS maximum spans startup, switching and restart. Short spikes between polls can be missed. Quiet RSS is one sample at the end of the CPU window. CPU is the change in process CPU time divided by elapsed wall time, expressed as a percentage of one logical core. The JVM heap limit excludes native memory. The results exclude Electron, any build daemons and transitive child processes.

Trust applies to an entire project. The file gate rejects symlinks, traversal and nested Git roots for explicit editor requests. A trusted build can run code, resolve dependencies and read other files. The language server runs with the user's privileges. Treat repository selection as code execution consent.

## Editor verification

In a disposable project, open Demo.java with Java disabled. Type a dot after a String variable and request suggestions. Enable the project in Settings → General → Editor → Languages · Java (JDT LS). Repeat with the same file. Verify both toUpperCase overloads. Accept one and confirm that the syntax error clears after completing the statement. Complete ArrayLis and check that the editor adds the java.util.ArrayList import. Disable Java before deleting the project.
