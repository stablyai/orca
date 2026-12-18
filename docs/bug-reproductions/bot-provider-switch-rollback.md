# Roll back bot switching without losing chat history

This source rollback targets Orca `ad47c96d5b`. Its original reader rejects
`botChatOnly` in a saved Home selection. Even a delivered queue card can leave a
marked submission in the chat. Emptying the queue cannot make that history readable.

## Eligibility and snapshot

Keep profiles with active or pending chat-only Home overrides on the newer build.
The pinned reader can replay history but ignores `botChatOverride`. A connector
turn without an explicit provider could therefore go to the bot default. If
you cannot rule out overrides, do not downgrade. Use the newer build for
recovery, including any profile that acquires an override during preflight.

Identify the active Electron `userData` root before stopping the host. On a
standard macOS desktop this is `~/Library/Application Support/orca`. Confirm
the directory containing the active `orca-data.json` using the host's
`app.getPath('userData')` at initialization. For a dev instance read
`userData` in its `out/dev-instance.json` or `ORCA_DEV_INSTANCE`. Check
`<userData>/bot-provider-switch.json` directly at this root.

Stop all hosts sharing either location before taking a snapshot. Capture
the entire userData directory and the matching bot Homes together. Standard
desktop and shared development profiles use `~/.orca/bots`. An isolated
profile uses `<userData>/bots`. For each isolated verification, use a fresh
nonstandard userData path, restore the profile there and place the same
snapshot's Homes under its `bots/` before starting the host. Check every
expected `<folder>/bot.json` against its saved bot ID first. A missing
manifest can let recovery finish without verifying the provider.

## Check the stopped profile

With every host stopped, run this read-only check from the confirmed
`userData` root. Run it again in the validation copy before launching it.
Check both databases when present, since migration can retain a legacy
journal. A legacy match may be stale, so treat it as a reason to stop
until the discrepancy is understood.

```sh
(
set -eu
test -f orca-data.json || exit 1
test ! -e bot-provider-switch.json || exit 1
found=0
for db in agent-session-domain.db agent-session-journal.db; do
  test -f "$db" || continue
  found=1
  echo "$db"
  matches=$(sqlite3 -readonly -bail "$db" <<'SQL'
SELECT session_id,
       json_type(record_json, '$.botChatOverride') AS active_override,
       json_type(record_json, '$.stagedTargetSelection.botChatOnly') AS pending_override
FROM agent_session_records
WHERE json_type(record_json) IS NOT 'object'
   OR json_type(record_json, '$.botChatOverride') IS NOT NULL
   OR json_type(record_json, '$.stagedTargetSelection.botChatOnly') IS NOT NULL;
SQL
  )
  if test -n "$matches"; then
    printf '%s\n' "$matches"
    exit 1
  fi
done
test "$found" = 1
)
```

Proceed only on exit code zero with database names and no result rows.
Any returned session ID, unreadable database, missing expected store or
uncertain profile identity blocks downgrade. Do not clear flags by hand.
Absence of the switch journal alone says nothing about these session flags.

## Rollback steps

1. In the newer build, let switches and recovery finish, drain queued sends
   and stop all hosts. Preserve a recovery snapshot of the profile and Homes.
   If `<userData>/bot-provider-switch.json` remains, even a committed switch
   can be undone when an older save drops its marker. Restart only the newer
   host to finish cleanup, then stop all hosts again. If the journal remains,
   do not downgrade or delete it. Run the stopped-profile check above.
   After any cleanup restart, **take a fresh snapshot of both userData and
   the matching Homes** once eligibility is confirmed. Use only this final
   stopped snapshot for isolated validation. If any host runs again, repeat
   the checks and snapshot before proceeding.
2. Build the older application with the reader and handoff fixes below. Use a clean,
   disposable source checkout of the older revision with the switch branch available
   locally. Install dependencies per the [development guide](../development.md).
   Use the pinned reader revision below so later upstream changes stay out of the backport. Do not run an
   unpatched older binary against the profile.

```sh
(
set -e
reader=7a059fbab3352ced2968377d951343d7f879e021
base=ad47c96d5bd1e240d36b638938ebf0bff8682ca5
test "$(git rev-parse HEAD)" = "$base" || exit 1
test -z "$(git status --porcelain)" || exit 1
git restore --source="$reader" -- \
  src/main/native-chat/agent-session-journal/durable-rows/journal-storage-row-schema.ts \
  src/main/native-chat/agent-session-journal/durable-rows/journal-storage-schema.ts \
  src/main/native-chat/agent-session-journal/outcomes/journal-outcome-format-1.ts \
  src/shared/agent-session/requests/structured-agent-session-send-mutation.ts \
  src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch.ts \
  src/main/native-chat/agent-session-wire/operations/structured-agent-session-provider-switch-commit.ts \
  src/main/native-chat/agent-session-wire/operations/structured-agent-session-queued-target-commit.ts \
  src/main/bots/bot-provider-switch-sync.ts \
  src/main/native-chat/agent-session-journal/outcomes/journal-home-handoff.test.ts
ORCA_BACKGROUND_LAUNCH=1 pnpm test src/main/native-chat/agent-session-journal/outcomes/journal-home-handoff.test.ts --maxWorkers=2
)
```

3. Follow the [development guide](../development.md) for dependencies and builds.
   Require a passing replay test and verify a previously switched chat in an
   isolated copy before using the rollback build. Check that earlier messages
   open and the bot default stays unchanged. If validation fails, return to the
   newer build with the untouched profile and its matching Homes.

For eligible profiles the backport keeps the base UI and accepts the extra
selection field in input rows, dispatched cards and submissions. Passing the
replay test alone does not establish safe routing for future turns.
No journal edits, queue deletion or schema resets are required. Other base
versions need separate compatibility testing.

## Interrupted switch recovery

On restart, the host reconciles the provider in an existing Home’s `bot.json`
with the saved bot before retiring the journal. A mismatched bot ID or failed
write keeps recovery pending. Other metadata stays intact.

For a Home identity mismatch, stop all hosts and preserve both the profile and its Homes.
Compare the journal's `bot` with the saved bot ID, locate that record's
`folder` under the profile's bots root and check the `id` in its `bot.json`.
If these disagree, do not edit IDs or copy a different bot's manifest.
Restore the entire profile from one known matching snapshot in isolation,
including the matching Homes as described above. Verify the IDs, Home
provider and chat selections there with the newer build
before resuming. Without a matching snapshot, keep the original stopped for
manual recovery.

When the journal identifies the affected sessions, the host keeps those sessions
on hold while it retries recovery. Other chats can start. Repair storage or
directory permissions if the hold persists. On Windows, Node cannot flush a
directory handle. Whole-bot switching is unavailable there. Individual chat
switches remain available, and existing journals are still read for recovery.

If the host cannot read or validate `bot-provider-switch.json`, ordinary chats
remain available. The host blocks bot workspaces, group members and new whole-bot
switches. Without a bot workspace lookup, it holds folder chats as a precaution.
Stop the host, preserve a snapshot of the profile and Homes,
then correct read access and restart. For malformed content, restore a consistent
snapshot (including bot Homes, the bot store and session records) in an
isolated directory and verify it before switching profiles. Keep the original
for recovery of newer messages. Do not discard the journal or mix snapshots.
