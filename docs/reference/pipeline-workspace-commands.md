# Workspace command actions

The `native-workflow-command@1` profile supports a single workspace command or a fresh native Chat turn followed by one workspace command. Run a published version through the standard [v3 Run](parameterized-pipeline-workflows.md#run-a-published-workflow) in an existing, managed local Git workspace. The project-scoped `pipeline.v3.template.discover` response advertises `execution["operation.workspaceCommand"]: 1` on supported hosts.

Use the same Command stage for a build, a test, data preparation or another script. For native scheduled or manual admission, see [Workflow triggers](pipeline-workflow-triggers.md). For keyed workloads and mixed Agent and Command groups, see [Parallel pipeline stages](pipeline-parallel.md).

## Author and run in Orca

1. Open **Pipelines → Templates → Create template**. Choose **Empty canvas**, then **Add stage → Command**. Use the same stage palette to add a Command to an existing Agent workflow. **Create with AI** can suggest a command to review and prepare from its proposal.
2. In the Command inspector, choose the **Run mode**. For a standalone executable, enter its path and ordered argument array. For a workspace script, supply its interpreter and script draft or choose an existing file. Select a **Command preparation workspace** from this project's managed local Git workspaces, then select or pin the installed executable.
3. **Write and pin script** opens the script draft for review and lets you choose a new workspace-relative path. **Save and pin script** creates the file in an existing directory and records its SHA-256. **Edit script…** saves to an existing file only after checking its expected digest. The editor retains your text on conflict. File preparation rejects symlink paths and binary scripts. **Refresh script text** checks the current file against the pin. Draft saves and AI authoring leave workspace files untouched.
4. Open **Execution** to set the optional workspace-relative working directory and timeout. Open **Input options** for stdin and **Result** for output capture. Use **Stage limits, schemas and bindings** for the Command's typed inputs and outputs. The run schema and output bindings are under **Workflow settings**. For a script that reads structured inputs, use **Bound inputs as JSON** and bind the values it expects.
5. Save the draft and choose **Validate and preview**. With a preparation workspace selected, preview also checks its script and working directory. If a file's bytes changed, review the change and refresh that file's pin in the inspector before validating again. Select **Publish version** and confirm the exact definition and digest as the trusted desktop owner.
6. Open the published version in **Templates**, select the workspace under **Local Git run workspace**, enter any run inputs, and choose **Start run**. Use **New workspace** if you need another worktree and make the pinned script bytes available there before starting. Orca verifies the exact published release and workspace at admission. **Graph**, **Timeline**, and **Run JSON** show the recorded exit code and accepted result when those receipts are available.
7. To reuse a command, choose **Reuse a published Command** in **Run mode**, select a stage and version from this project, and choose **Use exact version**. To inspect script text, select a workspace with a file that matches the published pin. The editor copies the referenced input and output schemas into the draft stage. Configure the new stage's bindings and publish the new workflow through the same owner dialog.

When a start is unconfirmed, reopen the published version in the same desktop session and choose **Retry start**. Orca sends the original request with its exact release, workspace instance, and validated inputs. If the host accepted it, the retry recovers the same Run and its receipts. Reopening the editor leaves the request ready for your decision.

After a Run completes or reaches a confirmed failure, **New run** opens the start form with the previous workspace and inputs selected. Choose **Start run** to submit a fresh request for that published version. The workspace can host another Run of the same release with its own process receipt. The previous Run and its receipts remain available by Run ID. A Run holding for reconciliation remains in its recovery flow.

For a minimal JSON script, commit `report.cjs` to the project and create the workspace from that commit. In the inspector use a self-contained Node executable with **Run a workspace script**, `report.cjs` as the script path, `[]` for arguments, `.` as the working directory, and **JSON from stdout** as the result format.

```js
process.stdout.write(JSON.stringify({ message: 'Workspace report completed' }))
```

Set the stage output schema to `{"type":"object","properties":{"message":{"type":"string"}},"required":["message"],"additionalProperties":false}`. Choose the executable and script in the inspector to fill their hashes. The path and SHA-256 fields also accept manual pins, and JSON drafts can still supply the same fields. **Download script** exports the proposal text for review outside Orca.

Commands start with an empty environment. Supply any required tool path or environment setting as a typed input for a reviewed script.

The current Command runner is available on macOS arm64 in managed local Git workspaces. It launches the pinned program with your host user's permissions. The runtime supports standalone Commands, acyclic sequences of Commands and fresh Agents, and Commands inside or after a Parallel or For each group. The ordinary workspace form creates the workspace first. The exact release page starts the run.

## Draft, review, and reuse

Use `kind: "operation"` and `target: { "namespace": "workspace", "selector": "runWorkspace" }` for the Command stage. Keep the draft's `operations` map empty and add its executor under `commands[stageId]`.

- An inline entry has `kind: "inline"` and a `definition` using the fields below.
- A reusable entry has `kind: "published"`, the exact release `key` and `digest`, and the published command's `stageId`. Project-scoped `template.listReleases` identifies releases with `commandStageIds`. `template.release` exposes their resolved `commands` alongside the plan and pins.

| Definition field            | Contract                                                                                                                                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `program: { path, sha256 }` | Absolute path and SHA-256 of an installed, relocatable native executable. A self-contained Node distribution works as a script interpreter.                                                                                           |
| `script?: { path, sha256 }` | Workspace-relative path and SHA-256 of a standalone script up to 1 MiB. Orca passes a private copy of the reviewed bytes as the interpreter's first argument. Resolve workspace data from the working directory.                      |
| `argv`                      | Up to 32 individual arguments. A string is literal. A script can also receive `{ "input": "key" }`, whose required stage input is a string, integer, boolean, or null. Strings stay intact and other scalars use their JSON spelling. |
| `cwd`                       | `.` or a directory relative to the workspace root.                                                                                                                                                                                    |
| `timeoutMs`                 | Positive integer up to 120,000.                                                                                                                                                                                                       |
| `input`                     | `none` or `stdin-json`. The latter sends the canonical bound input object to stdin. Use stdin for structured input or for data supplied to a direct command.                                                                          |
| `result`                    | `{ "kind": "exit" }`, `{ "kind": "json", "maxBytes": N }`, or `{ "kind": "artifact", "path": "relative/file", "maxBytes": N }`.                                                                                                       |

For manual pins, obtain the hashes of the executable and script on the chosen host with a tool such as `shasum -a 256` on macOS. Preview with an exact `workspaceId` and `workspaceInstanceId` to see the host's program, working directory and script checks. Preview can also show resolved command settings without selecting a workspace. The execution host independently computes and verifies the source hashes at admission and again from the private snapshots used for launch.

`WorkflowTemplates.prepare` resolves a published reference through the same-project immutable template releases and checks the release digest. The preview returns resolved `commands`. Desktop owner publication recompiles the saved draft against the preview receipt and commits the exact plan, operation pins, resolved definitions and reference provenance to the immutable release. Editing a draft or publishing a later version leaves previously pinned references intact.

AI authoring can propose a program with an argument vector or an editable script with declared schemas and prerequisites. **Prepare Command stage** transfers the starter into the inspector. **Refine with AI** proposes edits to a selected Command or proposal and applies only after confirmation. Scoped release discovery supplies exact same-project keys, digests, and stage IDs for reuse. The author can also prepare an inline definition from reviewed files and hashes. Run admission requires an owner call and an exact published release. Both authoring paths use the same resolved definitions and preview.

## Results and Run evidence

- **Exit** exports `{ "exitCode": 0 }` after a confirmed exit. A confirmed nonzero code is visible in the execution receipt and takes the failure edge. These are process observations.
- **JSON** reads one UTF-8 JSON object from bounded stdout. `maxBytes` is at most 32 KiB. The canonical JSON decoder and the stage's declared output schema check the object before it becomes available to bindings and route predicates.
- **Artifact** exports `{ "path", "bytes", "sha256" }` after reading a new regular file at the declared path. The parent directory must exist before launch. The limit is 4 MiB. Use an ignored output path so the result does not change the Git source revision. Existing paths, symlinks, hard links on the result, and out-of-workspace paths are rejected. The receipt describes the file at observation time. Recovery rechecks its digest when adopting a saved result.

The Agent stage can use free-form completion or schema-validated JSON. A successful native Chat turn captures its post-edit source revision and passes that pin to the Command stage. The command must preserve the source pin through result verification. Its inputs can bind typed values from the run or an accepted Agent JSON response. Workflow outputs can bind accepted command fields, and its terminal edges can test those fields with `typed-conditions@1`.

The native Run records a process dispatch intent before invoking `@orca/process-host`. The operation journal ties the attempt to the released command, bound inputs, workspace instance and source. The effect receipt represents observed command execution, and a separate acceptance records its validated result. The Run commits the selected edge with the existing transition decision journal. Read the process and acceptance evidence with `pipeline.v3.operation.receipt` under its existing host, project, workspace, run and invocation scope.

If execution is unconfirmed, including a timeout or a lost receipt, the original effect remains unknown and the Run holds. Restore and `pipeline.v3.operation.reconcile` can read the same attempt and adopt a durable result. They never spawn the process again. A code of zero or observed process termination alone does not verify an external business effect.

## Execution rights and scope

This capability is enabled for managed local Git workspaces on macOS arm64. Linux, Windows, SSH, WSL, folder workspaces, mobile initiation and workspace creation with a preselected Command workflow are outside the current execution profile. A different runtime needs the independently verified host executable and workspace bytes before it can advertise command execution.

Orca uses direct argv and an empty child environment. It neither starts a shell for argument interpolation nor forwards Orca credentials. Only owner-reviewed programs should run. The program itself runs with the host's OS permissions, including any filesystem and network access those permissions allow. Workspace path checks protect Orca's selected working directory, script snapshot and artifact read. They do not sandbox the command or prevent a same-user process from changing the workspace concurrently.

## Disposable verification

The native Run regression uses the template store, the standard Run and operation reconciliation RPCs, disposable Git worktrees, real process-host and a reopened SQLite journal. It substitutes a scripted Chat transport and retains native response settlement and the post-edit source pin.

```sh
ORCA_BACKGROUND_LAUNCH=1 timeout 900 pnpm test src/main/runtime/pipelines/v3/workflow-command-recovery.test.ts --maxWorkers=2
```
