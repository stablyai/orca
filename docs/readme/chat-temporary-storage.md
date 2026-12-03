# Chat storage and temporary data

`ORCA_CHAT_SCRATCH_DIR` contains persistent reports and attachments. Retaining a chat retains
that directory. It is not a disposable build directory.

Native chats with the inline visuals skill also receive `ORCA_CHAT_TEMP_DIR`, a private
directory on the executing host for disposable data: dependency installs, private caches,
source checkouts, build output and test environments. A chat keeps the same directory across
launches, so a restarted agent finds its environments again. Never keep the only copy of source
changes, reports or user files there. Move final artifacts to scratch or the workspace before
replying. When visuals are unavailable Orca strips both inherited paths, preventing cross-chat
writes. This works on the execution host, including remote hosts, without client filesystem
access. Older hosts continue to provide only the scratch path.

Cleanup runs with the existing chat-storage sweep (after two minutes, then every six hours).
It first verifies the executing host's retained chat roster and live agent and terminal activity.
Active chats and unknown activity keep their temporary data. Inside an idle chat, entries that
have not changed for seven days can be removed; a removed chat's non-Git temporary data can
also be removed. A `.git` file or directory and bare Git repositories keep source and history,
even after the chat is removed. Ownership markers are required; symlinks are never followed.
Unreadable data and scans exceeding their metadata budget are kept and reported incomplete.

In Settings → Workspace cleanup → Profile storage, an explicit preview and confirmation can
also include ignored `node_modules`, `out`, `dist`, and `build` directories at recognized package
roots in old temporary Git copies. This option starts off. Git-tracked files, nested repositories,
source trees, scratch reports and credentials are not selected. The host checks Git and live
activity again before removal. An active chat can keep all of its old copies; this is not a disk
quota or a promise to reclaim every old directory. Generated-output cleanup is manual, not
part of the periodic sweep.

Before removal, an entry is parked in the same directory and checked again. A durable recovery
receipt records its original name and filesystem identity. Interrupted cleanup is restored and
reviewed afresh; an occupied original name or unverifiable receipt keeps the parked data and
appears in the preview. Recovery never blindly resumes deletion. At most 200 entries are
removed per run. Modification and change times determine age; access time does not.

Inspect the executing host's temporary data from the command line:

```sh
pnpm reclaim-chat-temp --state-directory "/path/to/Orca/profile"
pnpm reclaim-chat-temp --state-directory "/path/to/Orca/profile" --json
```

The profile path is explicit. The standalone command cannot prove live host activity and does
not delete data: `--apply` refuses with a link to the host-owned cleanup flow in Settings.
Use the profile overview below for sizes.

Legacy `chat-scratch` contents are never silently migrated or deleted. They may contain user
reports and unmerged work mixed with old build caches. Audit and migrate them individually.
Managed provider homes, credentials, SQLite databases and chat history are outside this cleanup.
Compacting a conversation does not mean its append-only provider log becomes smaller.

For old dependencies and generated files in registered Git worktrees, use the existing
[worktree storage maintenance](./worktree-storage-maintenance.md). For removing worktrees
themselves, use the existing workspace cleanup preview and its dirty-file, unpushed-commit,
active-agent and branch-preservation checks.

## Profile overview

```sh
pnpm storage:overview --state-directory "/path/to/Orca/profile"
pnpm storage:overview --state-directory "/path/to/Orca/profile" --json
```

This read-only command reuses the workspace space scanner and its cancellation/capacity limits.
It compares bytes referenced by all paths with unique allocated bytes, counting hardlinked
history once within each top-level folder and once across the profile. Top-level folders
can overlap through hardlinks, so use the profile total rather than summing folder totals.
Symlinks are counted but never followed. Skipped entries are explicitly marked incomplete;
a capacity error is a failed scan, not zero usage. Concurrent writers can change a snapshot.
The scan does not read file contents, tokens, credentials or transcript payloads. APFS clone
sharing and hardlinks outside the selected profile are not resolved, so allocated bytes do
not imply reclaimable bytes. The overview does not select files for deletion.
