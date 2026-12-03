# Windows process termination proof for pipeline v2 checks

The opt-in [Windows job runner](../../src/main/windows/windows-job-process.ts) is the backend for Windows pipeline v2 checks that request termination evidence. V2 checks persist the termination fact alongside the check outcome. V1 checks use their existing runner.

## Launch and proof

The runner accepts a **trusted program and literal arguments** with three piped streams. The process worker uses process-host's `resolveSpawn(spec, 'win32')` for command preparation, including npm and pnpm shim detection and the existing `.cmd` and `.bat` quoting. It builds a Unicode environment and uses Windows cwd-first executable lookup, followed by the supplied PATH. Bare names resolve with the executable suffixes used by process-host. The job launch hides the Windows console and carries only the three standard handles in its inheritance list. Input is written incrementally, then closed for EOF. Output capture uses the process-host head or tail cap per stream and supports byte capture.

Batch fallback first considers a case-insensitive explicit `ComSpec` key, then the ambient `ComSpec` captured before the worker starts, then the host's absolute System32 `cmd.exe`. Each candidate must be a fully qualified path to an existing executable. Conflicting explicit spellings and invalid candidates fall through. The worker hands the selected path directly to `CreateProcessW` as the application name. Recognized shims keep their direct targets, and the check's original environment stays available to the child.

The existing N-API addon creates two unnamed, non-inherited kill-on-close jobs without breakaway. It starts a hidden, suspended copy of the running host image with handle inheritance disabled and verifies its membership in the custody job. The worker duplicates the three inheritable stdio handles only into this suspended process. The root creation uses that process as `PROC_THREAD_ATTRIBUTE_PARENT_PROCESS` and specifies both the exact stdio handle list and the check's own job list. A concurrent libuv spawn from Orca sees only Orca's non-inherited copies. The worker terminates and reaps the suspended handle parent before it verifies the root in the held check job and resumes the root. The custody handle remains held until cleanup, so losing the worker or host closes the jobs and ends their members. A host whose existing job is incompatible with nesting, or whose Windows kernel declines a required attribute, gets a pre-execution refusal with a Win32 error. [Process and thread attributes](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute) · [Nested jobs](https://learn.microsoft.com/en-us/windows/win32/procthread/nested-jobs)

The worker holds the same job until the root process handle is signaled, the root exit code is read, both output streams are drained, and the job reports `ActiveProcesses == 0`. A descendant can continue after the root exits and keep the result pending. Cancel, timeout, and a configured output barrier can terminate the held job and must establish those same facts. Stop and post-quiescence output drain have bounded verification windows. This is proof about the job-owned Windows process tree. Effects mediated by a service, a separate execution host, or another out-of-job process require their own evidence. [Job objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) · [Job accounting](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_basic_accounting_information)

## Integration contract

```ts
runWindowsJobProcess(
  spec: ProcessSpec,
  outputCapture?: 'head' | 'tail'
): Promise<
  | {
      kind: 'quiescent'
      proof: 'windows_job_empty'
      stop: null | 'cancel' | 'timeout' | 'output_limit'
      result: ProcessResult
    }
  | { kind: 'not_started'; reason: string; win32Error?: number }
  | { kind: 'unknown'; reason: string; win32Error?: number }
>
```

[`runPipelineChecks`](../../src/main/runtime/pipelines/pipeline-evidence.ts) selects this runner only for `proveTermination && process.platform === 'win32'`. A `quiescent` result with `stop === null` retains its normal check outcome, including known zero and nonzero exits. A stop supplies a termination fact and an incomplete check result, even when the root exited zero before its descendants were stopped. A timeout sets `timedOut`. An output barrier retains the captured prefix or suffix and sets `outputTruncated`.

The strict check receipt recognizes `windows_job_empty` as proof of a terminated process effect. A `not_started` contributes the absence of execution for this command and keeps prior commands' facts intact. An `unknown` holds the invocation before any subsequent check or effect. The runner discards partial output as result evidence when proof is lost. An exception or lost worker reply is unknown unless the backend supplied an explicit pre-execution refusal. The legacy `onChildTerminated` notification carries no durable proof.

`runWindowsJobProcess` accepts default stdio, `'pipe'`, or exactly three `'pipe'` entries. It refuses detached, custom launch, alternate stdio, serialization, and custom or POSIX termination policies before execution. It supports AbortSignal, optionally null timeout, input, raw stderr observation, and the bounded result fields. Select it on the Windows host executing the check, regardless of the client that requested the check.

## Packaging and Windows validation

Desktop loads the patched `@vscode/windows-process-tree` N-API package. Orcad loads the same addon from its staged native artifact. Both require the compiled `openPipedJobV2` export for isolated handle inheritance. Windows build reuse, relay staging and runtime loading check the capability. A stale addon with only `openPipedJobV1` yields `not_started` for the opt-in backend.

Use a disposable Windows x64 or ARM64 machine with Node 24, the project's pinned pnpm, and the Developer PowerShell for Visual Studio with a matching Windows SDK and compiler. From the exact checkout:

```powershell
$env:ORCA_BACKGROUND_LAUNCH = '1'
pnpm install --frozen-lockfile
pnpm run rebuild:node
node tests/tools/windows-job-process/run.mjs
```

The final command runs the process worker against the rebuilt npm addon. It covers Unicode input, cwd, relative quoted PATH, literal argv, batch fallback, recognized shims, root and descendant exit ordering, compatible and refused enclosing jobs, cancel, timeout, output limit, lost worker proof, missing program, and a stale-addon shape. It verifies that checks drain both pipes and return proof while ordinary parallel libuv children are still alive. A benign cwd `cmd.exe` and a separate interpreter fixture exercise uppercase explicit and ambient `COMSPEC` and the absolute System32 fallback when the key is absent. The nested-job harness creates its own enclosing jobs. A runner whose outer job disallows the harness placement needs a disposable Windows session with compatible nesting.

The same smoke test runs v2 checks with zero and nonzero exits, a refused first or subsequent launch, and a verified stop.

For the raw addon transport, point the same fixture at the extracted Orcad payload built from this checkout on the approved Windows lane:

```powershell
node tests/tools/windows-job-process/run.mjs --relay='C:\temp\orca-exact-source-orcad'
```

The payload must contain `windows-job-process-worker-entry.js` and `windows-process-tree.node`. The fixture copies both into temporary storage and records pass/fail per scenario. Retain the full command output, source commit and tree, Windows build and architecture, Node version, and SHA-256 of the tested addon and worker. The fixture uses no desktop window. macOS cross-compilation of the C++ code checks headers and types. Windows runtime acceptance requires running the fixture on Windows.
