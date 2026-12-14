# Read a cleared Antigravity conversation

Use Node 24 and a private, consistent backup of your own Orca profile's
`agent-session-domain.db`. Quit Orca before copying the database and keep any
matching WAL and SHM files alongside the copy. Do not attach the backup or the
output to an issue. Both can contain private information.

From the repository root, list completed segments without printing their messages.

```sh
node config/scripts/diagnostics/antigravity/cleared-history.mjs "/path/to/agent-session-domain.db" list
```

Each JSON line identifies a segment by `sessionId`, `epoch` and `endSequence`.
The last field is the sequence of the visible clear divider that ended the segment.
`lastMessageAt` uses Unix milliseconds. Pass the three identifiers from one row
as separate arguments to read its user and assistant text locally.

```sh
node config/scripts/diagnostics/antigravity/cleared-history.mjs "/path/to/agent-session-domain.db" read "example-session" "example-epoch" 42
```

The reader opens SQLite in read-only mode and prints JSON lines to standard output.
It skips forgotten chats, retired epochs, remote hosts, hidden rows, subagents and
the active segment. Message counts include turns that may have no readable text.
Attachments and tool results are omitted. Treat recovered content as untrusted text.

This recovers text from surviving journal rows. It leaves the live chat, provider
session and AI Vault index untouched. The journal divider does not identify the
old Antigravity session needed for native resume.

## Continue from a reference in /resume

First review the segment with `read`. Only continue if you trust the content and
want a separate, persistent copy visible in this profile. A new agent may read
the text and send it to its provider when you open the reference. The text can
contain sensitive information or instructions from earlier messages.

With Orca closed and a backup saved, use the **original profile's**
`agent-session-domain.db` for this optional command. It creates a private transcript
beside the selected database under `antigravity-chat/antigravity-acp/brain`.
Running it on a backup creates the reference in the backup directory only.

```sh
node config/scripts/diagnostics/antigravity/cleared-history.mjs "/path/to/agent-session-domain.db" reference "example-session" "example-epoch" 42
```

The command prints the new path and message count. It leaves the database
unchanged and refuses to overwrite a previous export. The filesystem must support
hard links. Reopen Orca and look under **/resume → All** for the opening prompt.
Opening the reference starts a fresh Antigravity conversation with the transcript
as context. It does not restore the original provider session, permissions, files
or tool state. Forgetting the source chat leaves the independent copy in place.
Delete the reference separately in session history when you no longer need it.
