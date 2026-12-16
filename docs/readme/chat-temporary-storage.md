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

Cleanup uses the existing serialized chat-storage sweep: after two minutes, then every
30 minutes, with a one-minute follow-up while it is reclaiming pressure. The ordinary aged
pass still checks the retained-chat roster and live activity before removing old non-Git
entries. Automatic Git removal always goes through recovery archival, including when a
workspace inactivity rule allows discarded local changes.

Each owned temporary namespace has a soft 20 GiB budget and the profile volume has a
40 GiB free-space reserve. An incomplete size measurement is explicit and can trigger a
conservative cleanup pass. Per-copy source/Git modification and change times determine its
one-hour inactivity threshold; an active long-lived chat does not protect every old copy.
Active process working directories and command references, registered workspaces, locked
worktrees, unreadable process evidence and incomplete Git dependency scans retain the data.
No agent-count limit is imposed. macOS/Linux use local process evidence; Windows uses the
executing host's existing activity authority when local evidence is unavailable. Unknown
activity in the standalone command prevents deletion.

Below both limits, automatic sweeps also check idle chats. A retained chat's copies and
generated output must age for seven days or the longer configured retention period.
A chat confirmed absent from the roster uses the one-hour threshold. Closing a tab
does not by itself remove its chat record. Missing activity or roster evidence prevents
this additional cleanup. The sweep checks again after parking and restores the entry
if the chat became active or changed ownership. Both scans resume in folder-name order
so a slow first directory cannot permanently exclude later chats.

The recovery pass first removes only Git-proven ignored and untracked generated directories
at recognized package roots. It then archives eligible whole clones or linked worktrees,
including dirty and unpublished work, before removing them. Recovery lives in private profile state,
outside agent-writable scratch/temporary directories:
`state/temporary-checkout-archives/CHAT_KEY/temporary-checkout-archive`.

Each version-2 record stores a verified bundle of unpublished refs and the staged index tree,
plus changed/untracked file contents, symlinks and local Git configuration in a shared SHA256 file
store. Clean tracked files come from Git. Ignored regenerable directories (`node_modules`, build
output and package caches) are excluded. Other ignored data, including `.env` and local configs,
is limited to 8 MiB per copy; larger private data keeps the source with a reason. Dangling objects,
reflogs and history reachable from network remote refs are not archived. Registered repositories
can supply published bases when a disposable clone's local origin is already gone. Shallow copies
are eligible only when local published object stores let the independent verifier prove complete
history. Missing parents, unsupported layouts, filters, locks or failed verification retain the
source. Cleanup does not fetch missing history.

Keep the record, its `work.bundle` and referenced `files` payloads together. Published history is
an explicit recovery prerequisite: restore uses a local published repository if available;
`--fetch-published` permits retrieving missing history from the recorded HTTPS/SSH remote.
Without that flag missing prerequisites fail before creating the destination. Restore uses a
fresh destination, restores staged/unstaged state, and creates an independent standalone Git
repository, including for former linked worktrees.

The same serialized sweep compacts old version-1 archives, prunes unreferenced file payloads,
and expires records after 30 days or when the profile archive exceeds 10 GiB (oldest first).
This recovery archive is bounded storage, not a permanent backup. Incomplete inspection or
unverified dependencies postpone removal and appear as incomplete maintenance in Workspace Cleanup.
Deleting a chat does not itself delete its recovery records. Expiration does not touch a copy
that has already been restored.

A complete reverse-dependency census protects alternates suppliers and live or locked Git
worktree registrations. Dependents are reclaimed first. The same census runs again after
parking, together with repeated process and exact file-identity checks. New dependencies or
late edits restore the parked source. Private linked-worktree registration is disposed only
after its source has a verified recovery record; other worktrees and common objects survive.
A failed registration disposal is retained and reported separately.

Discovery is bounded and carries a cursor between serialized passes. Selection normally has
a one-minute budget; a started preservation operation can finish beyond that budget, with
bounded Git subprocesses, one packing thread, limited pack memory and a disk-reserve monitor.
No work runs on typing/rendering paths. Ownership markers and plain-directory checks are
required; nested repositories, special files and unsupported names remain protected. A soft
budget can remain exceeded when activity, dependencies or verification prevent removal.

Settings retains its explicit v2 preview/confirmation for old generated caches, optional
whole-copy expiry and legacy scratch build caches. Old clients keep their previous request
shape and cannot supply cleanup paths or callbacks. Scratch reports, managed provider homes,
credentials and session databases remain outside the automatic temporary-copy policy.

New native agent environments receive `ORCA_CHAT_PNPM_STORE_DIR` and default `pnpm_config_store_dir` and legacy
`npm_config_store_dir` values pointing to one profile-wide pnpm store. Explicit user store settings win.
The store is writable for that launch; inherited injections from another profile are removed.
pnpm's default import method uses filesystem clones or hardlinks when available and falls back
to copying. Old stores are retained rather than deleted while other installs may still reference
them. The existing low-disk notice also checks the profile volume, including folder-only setups.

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

The profile path is explicit. Ordinary `--apply` refuses because the standalone inventory
cannot prove live host activity. Explicit bounded modes use the same process checks and
checked deletion machinery as the automatic sweep:

```sh
pnpm reclaim-chat-temp --state-directory "/path/to/Orca/profile" --generated-only --chat-key CHAT_KEY --json
pnpm reclaim-chat-temp --state-directory "/path/to/Orca/profile" --reclaim-checkouts --chat-key CHAT_KEY --apply --json
pnpm reclaim-chat-temp --restore-record "/path/to/archive/records/ID/record.json" --destination "/new/recovery/path"
```

Without `--apply` these modes preview eligibility. Omit `--chat-key` to consider all owned
namespaces. `--budget-gib`, `--minimum-free-gib` and `--min-age-hours` override only that
invocation; `--passes` runs up to 32 bounded passes with one queue. `--max-run-seconds`
changes the selection budget (at most 600 seconds). `--checkouts-only` skips generated-output
selection when it was already performed. JSON measurements marked partial are lower bounds.
Progress is emitted as structured archive/kept/removed events; shutdown restores parked work.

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

Archive-only maintenance uses the same application mechanism:

```sh
pnpm reclaim-chat-temp --state-directory "/profile" --reclaim-checkouts --archives-only --apply
```

For clones whose local origin is gone, `--published-repository /existing/registered/repository`
provides locally available network remote refs; it does not publish or change that repository.
