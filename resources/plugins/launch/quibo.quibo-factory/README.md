# Quibo Factory

Bundled plugin for the factory UI. It contributes the Kanban panel (`src/panel.tsx`), the Inbox
panel (`src/inbox-panel.tsx`) and the Workers panel (`src/workers-panel.tsx`), all declarative components.
The Inbox groups messages into threads by ticket ID, or by agent pair when there is none
(`src/thread-grouping.ts`); ack state is the message's `read_at`, and viewing never sets it.
The Workers panel lists herdr agents named `<role>[-<ticket>[-<suffix>]]`; `herdr` must be on `PATH`.
Its top card is for the agent named `architect` (or `architect-*`): unread messages to `architect` are the
queue depth, the newest `read_at` is the last wake, and the button focuses that pane in herdr.
The worker reads tickets and messages through `worker/quibo-core.mjs`, a generated copy of `@quibo/core`'s
read-only reader and MCP client. `worker/quibo-herdr.mjs` is generated the same way from the herdr adapter:
run `pnpm generate:quibo-factory-core` after changing either, then update the `contentHash` in
`../bundled-plugins.json`.

The Inbox can send: **New message** calls the factory MCP server's `send_message` and the reply bar in an open
thread calls `reply` on the latest message of the chosen sender (the newest by default; `worker/compose.mjs`);
nothing is typed into agent sessions. Set
**MCP hub folder** to a folder whose `workspace.json` (plus `workspace.local.json`) has an `mcp` entry for a
server that writes to the same database the Inbox reads. The server decides the sender identity, so set it in
`mcp.env` if it needs one. A failed send keeps the draft and shows the error.

**Sample data** (setting `sampleData`, or **Show sample data** on a panel that cannot load) makes Kanban, the
ticket view and Inbox show invented rows from `worker/sample-data.mjs` without opening any database, and marks
them as sample data. Send and reply are refused before the MCP hub is read. The Workers panel is unaffected.
Without sample data, set **Database env file**; on macOS only, an empty setting falls back to the Keychain
entry `quibo-factory-dsn`.

After editing any file here, update this plugin's `contentHash` in `../bundled-plugins.json`.

Cards show the ticket's `id`, `title` and `flow`, plus whatever its `body` JSON carries: `worker` (or
`assignee`, `owner`), `prs` (URL strings or `{url, repo, number}`), `tokens` and `costUsd`. Absent
fields are left out.

Pressing a card opens its detail view in place of the board (`src/ticket-detail.tsx`, `worker/detail.mjs`): the
spec summary (`body.spec` as text or `{summary}`, else `body.summary` or `body.description`), every PR
with its `status`, `state` or `merged` field, the assigned agent, and the ticket's latest 200 rows
from the `events` table in chronological order. PR status is what the database records; GitHub is not
queried.

The panel searches ID, title, workflow and owner, and filters by workflow, owner and status. Active
excludes the done column. A ticket needs a human when `body.humanGates` is not empty or
`body.waitsOn` names one of the configured waiters. The canary filter appears once an ID pattern is set.
