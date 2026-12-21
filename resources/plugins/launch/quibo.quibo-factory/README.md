# Quibo Factory

Bundled plugin for the factory UI. It contributes two declarative panels: `factory`
(`src/factory-glance-panel.tsx`), a compact glance in the right sidebar, and `factory-main`
(`src/factory-panel.tsx`), the main-area Factory view, with tabs Needs you (the Inbox, with a badge counting what waits on you), Board, Workers, Goals, Org (Members, Workflows, Machines,
Budgets, Agents) and More (Health, Costs, Projects, Panels). The sections below call each tab a panel;
a tab starts loading and polling the first time it is opened, and the org switcher sits above the tabs.
The Inbox groups messages into threads by ticket ID, or by agent pair when there is none
(`src/thread-grouping.ts`); ack state is the message's `read_at`, and viewing never sets it.
Unread mail addressed to the human (the needs-a-human names, else `human`) gets a **Mark read** button that
acks it through the factory MCP server. The Inbox tab header, the Factory sidebar tab and a status bar item count that
mail within the latest 100 messages. In sample data the ack stays in memory.
The Inbox and the status bar count reload every 5 seconds, and within a second when the database sends
`NOTIFY messages`; as for tickets below, Quibo only listens.
The Workers panel lists herdr agents named `<role>[-<ticket>[-<suffix>]]`; `herdr` must be on `PATH`.
With an organisation active, a worker is its own when its folder is inside a project's, its `origin` remote is a
project's repo, or its ticket is one the engine knows (`T-19`, or the `Q-387:` that starts a title). Workers known to
be elsewhere are left out; any others are listed under **Unassigned** and do not count against the cap.
Its top card is for the agent named `architect` (or `architect-*`): unread messages to `architect` are the
queue depth, the newest `read_at` is the last wake, and the button focuses that pane in herdr.
Each row also shows the session's context size, amber from 120k tokens and red from 150k, where a
handoff to a fresh agent is recommended; both are plugin settings. The worker
takes the session id herdr reports (install the herdr agent integration) and reads the usage numbers
from the end of that Claude Code or Codex transcript on the same machine, so the figure is as of the
last response. Claude transcripts do not state the window size, so only Codex rows show a percent.
A banner at the top lists the Architect and any worker past the handoff size, including ones past the list cap.
**Compact** types `/compact` into that row's pane, only when clicked and only while it is idle or done.
A worker idle or done for over 20 minutes (last transcript write, or time watched without one) shows how
long. **Close idle workers** lists them and, once confirmed, closes each pane only if a fresh read still
finds it idle. The Architect is never closed. A background task running under an idle session is not seen.
**Stale sessions** lists idle or done sessions whose ticket has been in a done column of the selected
database for over 24 hours (by `updated_at`). **Clean up** asks first, then reads the
ticket and the panes again before each close. The Architect, running or blocked agents, and names that
do not point at a ticket in that database are never listed. Only herdr panes are covered.
Each worker row also has **Pause** (running only; sends Esc), **Resume** (idle only; asks it to continue)
and **Stop** (closes its pane), each behind a confirmation and re-checked against the live panes. The last
100 attempts are kept as an audit log in the plugin's storage; the five newest are listed in the panel.
The search box and role filter (`src/session-filter.tsx`) narrow the listed sessions as you type, by
ticket ID, role or name; workers past the list cap are not searched.
The Local hubs panel (`src/projects-panel.tsx`, `worker/projects.mjs`) switches between hubs (folders with a
`workspace.json`) without a restart: the selected hub's Postgres DSN then feeds the Kanban, Inbox and
Workers panels, and only a choice of "Plugin settings" goes back to the env file or Keychain. Before any
choice, a discovered hub applies only when no env file is set. The Health panel (`src/health-panel.tsx`)
shows status and latency for the selected hub's Postgres, MCP server and heartbeats; a heartbeat (green-watch, for one) also shows when it last
beat, which is its last poll time.
The worker reads tickets and messages through `worker/quibo-core.mjs`, a generated copy of `@quibo/core`'s
read-only reader, MCP client and project switcher. `worker/quibo-herdr.mjs` is generated the same way from the herdr adapter:
run `pnpm generate:quibo-factory-core` after changing either.

Each worker has a Chat button (`factory-workers:chat`): it opens that local worker in a terminal of the
focused workspace with the Chat view, and lets you send text to that worker's pane only. Turn the Chat
toggle off for the raw terminal. Approvals, questions and interrupts are answered in the raw terminal.

A card run by another machine has a **Watch** button (`terminal:send`): it opens a tab on that SSH host showing
the run's terminal under a "Running on Mac mini" header. Typing goes to the agent; Ctrl-] or closing the tab
only stops watching. Setup: `docs/quibo/REMOTE-RUNNERS.md`.

The Inbox can send: **New message** calls the factory MCP server's `send_message` and the reply bar in an open
thread calls `reply` on the latest message of the chosen sender (the newest by default; `worker/compose.mjs`);
nothing is typed into agent sessions. With a
project selected, send and reply use the `mcp` entry in that project's `workspace.json` (plus
`workspace.local.json`); otherwise set **MCP hub folder** to a folder that has one. Either way the server must
write to the same database the Inbox reads. The server decides the sender identity, so set it in
`mcp.env` if it needs one. A failed send keeps the draft and shows the error.

The Kanban reloads every 10 seconds, and within a second when the database sends `NOTIFY tickets`
(the worker holds one `LISTEN` session, `src/bridge/pg-feed.ts` in `@quibo/core`). Quibo creates no
triggers, so without a sender on the engine's side only the 10-second poll applies.

The Agents panel (`src/agents-panel.tsx`, `worker/agents.mjs`) reads the selected project's agent, skill and MCP
files (hub config key `agents` overrides the Claude Code paths) and shows them read-only, without secret values.
It reads the folder on this computer only.

**Sample data** (setting `sampleData`, or **Show sample data** on a panel that cannot load) makes Kanban, the
ticket view and Inbox show invented rows (`src/bridge/fixtures.ts` in `@quibo/core`) without opening any database, and marks
them as sample data. Workflows, Members, Budgets and Machines show invented rows with their write controls disabled, and
the worker refuses writes without reaching the engine. Send and reply are refused before the MCP hub is read. The Workers panel is unaffected.
Starting Quibo with `QUIBO_FIXTURE_MODE=1` forces sample data on (the setting cannot turn it off) and also gives
the Workers panel invented agents. No database, hub, MCP server, terminal host or session transcript is read.
Without either, set **Database env file**; on macOS only, an empty setting falls back to the Keychain
entry `quibo-factory-dsn`.

After editing any file here, run `pnpm generate:quibo-factory-core`: it writes the `contentHash` values in
`../bundled-plugins.json`.

Cards show the ticket's `id`, `title` and `flow`, plus whatever its `body` JSON carries: `worker` (or
`assignee`, `owner`), `prs` (URL strings or `{url, repo, number}`), `tokens` and `costUsd`. Absent
fields are left out.

**Open Worktree** (`worker/worktree.mjs`) opens the workspace whose name, branch or folder carries the
ticket ID as a whole word, using `workspace:read` and `workspace:write`. With several matches it asks
which one; with none it says so. It does not create workspaces.

The board's columns sit side by side and scroll sideways when the panel is narrow. A card can be dragged
onto In progress only where the engine already offers that move: a Queued card it can launch, or a Spec
card whose approval you can give. Dropping it does the same as the Launch or Approve button in the
detail view. There are no other drag targets, and nothing is draggable while offline or without an engine.

Pressing a card in the Review column does the same and then shows Source Control (diff and PR checks);
a ticket with no matching workspace opens its detail view instead.

Pressing any other card opens its detail view in place of the board (`src/ticket-detail.tsx`, `worker/detail.mjs`): the
spec summary (`body.spec` as text or `{summary}`, else `body.summary` or `body.description`), every PR
with its `status`, `state` or `merged` field, the assigned agent, and the ticket's latest 200 rows
from the `events` table in chronological order. PR status is what the database records; GitHub is not
queried.

The Needs you tab (the Inbox) opens with the **Needs you** queue, each entry tagged with its reason, in this order:

- **Escalation**: unread urgent mail addressed to the human (within the latest 100 messages).
- **Approval needed**: a ticket with a step waiting for approval.
- **Merge waiting**: a ticket in the review column with a PR that needs a human and was not stopped for its owner.
- **Spec approval**: a ticket that needs a human and is in the spec column, or has a gate naming `spec`.
- **Blocked**: a ticket the engine stopped for its owner, any other ticket that needs a human and is not done, and every factory worker herdr
  reports as blocked.
- **Goal off track**: an engine goal whose metric is behind the time passed, or whose money is spent faster than time.

The "Needs you only" switch hides the rest of the Inbox.

The app signs in with one computer's token. While Run agents is on for that computer, agents there can
read the token, so it cannot approve, reject or change machines. The panel asks before turning it on
for that computer; see "Approvals and Run agents" in `docs/quibo/ENGINE-SETUP.md`.

The panel searches ID, title, workflow and owner, and filters by workflow, owner and status. Active
excludes the done column. A ticket needs a human when `body.humanGates` is not empty or
`body.waitsOn` names one of the configured waiters. The canary filter appears once an ID pattern is set.

Set **Auto-close workflows** to the workflows the engine closes by itself (`AUTO_CLOSE`): their
tickets show **Auto close** and tickets on any other workflow show **Manual close**. No badge while empty.

In the Inbox, a ticket ID opens that ticket's drawer and an agent name focuses its herdr pane. Each message shows
its delivery status: queued, notified (only when the engine records `notified_at`), acked or replied. The router
badge follows the project heartbeat whose name contains `router` or `dispatch`; without one it reads "not monitored".

## Costs

The Costs panel adds up tokens and estimated USD/EUR cost by account, ticket and day, with CSV
export. It reads local Claude Code and Codex transcripts with the app's usage parsers and prices;
an account is an agent home folder (the defaults plus the `usageAccounts` setting). A session belongs
to a ticket when its folder or branch names the ticket ID. Tickets without a local transcript (remote
hosts, other machines) show the totals the engine reported. Accounts managed by the app are not
listed separately.

Budgets are soft: set daily or per-ticket USD or token tiers (`10`, or `notice=5, high=10`) and
crossing one shows a warning naming the highest tier reached in the Inbox and the status bar.
It can suggest a cheaper model by task type (the ticket's flow, e.g. `docs=haiku`) and a dispatcher
pause. These are recommendations only: nothing is stopped or switched.
Spend is rechecked every five minutes and counts only what the Costs panel can see.

**Organisations.** The **Organisations** setting is a JSON list of `name`, `engineUrl` and
`engineTokenFile`. The `organisation` status item switches to the next one on a press, and every panel has
the same switcher at the top. The single **Engine URL** and **Engine token file** settings are copied into
the list on first start and keep counting as one of the organisations. Only names reach the panels.

**Orgs engine.** With the **Engine URL** setting filled in (and **Engine token file**, readable by you only),
the Kanban and ticket detail read the engine's tickets (`worker/engine.mjs`); everything else still reads
the factory database, and nothing changes while the setting is empty. `worker/quibo-engine-client.mjs` is
generated by the same command as `quibo-core.mjs`. The `engine-connection` status item
and the other `engine-*` worker files are stubs, one worker and one `*-protocol.ts` file per feature.
