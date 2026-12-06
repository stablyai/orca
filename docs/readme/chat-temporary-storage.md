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
have not changed for seven days can be removed. Git copies remain protected unless the host
has an enabled inactive/delete rule explicitly allowing discarded local changes. That opt-in
also expires idle temporary Git copies after the rule's age (at least seven days). Disabling
or tightening the rule during a sweep stops its opted-in removals. A removed chat's temporary
data can also be removed; Git copies still require that opt-in. A checkout at the chat root
is removed as a whole. Ownership markers are required;
symlinks are never followed.
Unreadable data and scans exceeding their metadata budget are kept and reported incomplete.

In Settings → Workspace cleanup → Profile storage, an explicit preview and confirmation can
also include ignored dependency, build and cache directories at recognized package roots in
old temporary Git copies. This option starts off. New hosts also offer an explicit option to
expire whole temporary Git copies after seven days. Both that flag and legacy scratch cleanup
require the v2 reclaim capability; old clients retain Git copies. A separate opt-in applies the same
generated-output checks to legacy scratch copies. Git-tracked files, nested repositories,
source trees, scratch reports and credentials are not selected. The host checks Git and live
activity again before removal. Generated directories use their own age and a directory-marker
scan, rather than reading metadata for every cached file. Proven generated payload does not
renew a temporary copy's source lifetime; recent source and Git metadata still do. An active
chat can keep all of its old copies; this is not a disk quota or a promise to reclaim every old
directory. Generated-output cleanup is manual, not part of the periodic sweep.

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
reports and unmerged work mixed with old build caches. The explicit generated-output preview
can select old ignored caches in Git copies there; it never expires a scratch folder or its
source and reports.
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
Each top-level entry receives a share of the bounded scan, so a large cache cannot hide later
databases or storage folders. Symlinks are counted but never followed. Skipped entries are explicitly marked incomplete;
a capacity error is a failed scan, not zero usage. Concurrent writers can change a snapshot.
The scan does not read file contents, tokens, credentials or transcript payloads. APFS clone
sharing and hardlinks outside the selected profile are not resolved, so allocated bytes do
not imply reclaimable bytes. The overview does not select files for deletion.
