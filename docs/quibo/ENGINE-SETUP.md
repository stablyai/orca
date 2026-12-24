# Set up the Quibo engine

The Quibo engine keeps projects, tickets, members and budgets in a PostgreSQL database, and runs agents on your computers. The desktop app, a CLI and an MCP server are its clients.

The engine is not published or deployed: you build it from this repository. In the examples, replace `PASSWORD`, `HOST` and similar words. Never commit a real database URL or token.

## 1. Build and create a database

You need PostgreSQL running (tested with 17) and Node with `pnpm`. From the repository folder:

```sh
pnpm install
pnpm --filter '@quibo/engine...' build
```

The engine creates its tables, but not the database. As a PostgreSQL administrator, run this in `psql`:

```sql
create role quibo login createrole password 'PASSWORD';
create database quibo owner quibo;
```

`createrole` is only needed to create [member logins](#5-members-and-logins). The database must not be named `factory`.

## 2. Start the engine

Write a settings file. It must be yours, with mode 600:

```sh
mkdir -p ~/quibo-engine
(umask 077; echo 'QUIBO_ENGINE_DSN=postgres://quibo:PASSWORD@127.0.0.1:5432/quibo' > ~/quibo-engine/engine.env)
node src/packages/quibo-engine/dist/service/main.js run --env-file ~/quibo-engine/engine.env
```

It prints `Engine listening on http://127.0.0.1:7741`. Leave it running and use a second terminal. On first start it creates the tables, an owner named after your OS user, this computer, and a token, which it saves in the settings file as `QUIBO_ENGINE_TOKEN`.

| Setting                      | Default         | Meaning                                                               |
| ---------------------------- | --------------- | --------------------------------------------------------------------- |
| `QUIBO_ENGINE_DSN`           | required        | Database URL                                                          |
| `QUIBO_ENGINE_CENTRAL_DSN`   | off             | Shared database, see [central database](#4-central-database-optional) |
| `QUIBO_ENGINE_HOST`, `_PORT` | 127.0.0.1, 7741 | Listen address (loopback or Tailscale only)                           |
| `QUIBO_ENGINE_RUNNER`        | `orca`          | `orca`, `herdr` or `fake` (for trying things out)                     |

### Or run it as a service

Both options use the same settings.

#### macOS (launchd)

Stop the engine from step 2 first. With the build from step 1 and your database URL:

```sh
QUIBO_ENGINE_DSN=postgres://quibo:PASSWORD@127.0.0.1:5432/quibo node src/packages/quibo-engine/dist/service/main.js install
node src/packages/quibo-engine/dist/service/main.js status
node src/packages/quibo-engine/dist/service/main.js uninstall
```

- `install` also saves `QUIBO_ENGINE_CENTRAL_DSN`, `_HOST`, `_PORT` and `_RUNNER` if they are set. Later installs keep what the settings file already has.
- `Installed` means launchd accepted the job, not that the engine started. Run `status` a few seconds later; if it says `Installed but not running`, read the log it names.
- Settings are in `~/Library/Application Support/Quibo Engine/engine.env` and the log in `~/Library/Logs/Quibo Engine/engine.log`. Use that settings file in step 3 instead of `~/quibo-engine/engine.env`.
- To use other files or a second service, pass `--env-file`, `--log-file` and `--label` to `install`, and the same `--log-file` and `--label` to `status` and `uninstall`. A second service needs its own label, settings file, database and port.
- `uninstall` keeps the database, settings and log.
- The job runs this checkout with the Node that installed it. Run `install` again after moving the folder or changing Node versions.

Verified on macOS 15 with a temporary home folder, label, database and port, and the `fake` runner: `install`, `status`, reinstall, restart after the process is killed (about 30 seconds), `uninstall`, `--env-file` with `--log-file`, and a database that does not exist. **Not tested:** the default label in a real home folder, start after logout or reboot, the `orca` runner under launchd (including finding your agents on `PATH`), log rotation over time, a central database, and upgrading.

### Update the service

macOS only. See what an update would change; this changes nothing:

```sh
scripts/quibo-engine-update.sh --dry-run
```

It prints the current commit and build stamp, the target (`origin/main`), the engine commits in between, the pending migrations by name and the steps of the real run. Each `BLOCKED` line is a reason the real run would refuse. "No stamp" means the engine was built before it recorded its commit (Q-384).

If the service's checkout is too old to have `--dry-run` as described here, run the script from a newer checkout and point it at the service's one:

```sh
scripts/quibo-engine-update.sh --checkout ~/quibo --dry-run
```

To update, run the same command without `--dry-run`. In order, it:

1. Builds the target in a temporary worktree. If that fails, nothing was changed.
2. Saves a `pg_dump` and the current build in a new folder under `~/quibo-backups`. A central database is included when the engine's login owns it.
3. Updates the checkout, installs and builds, then runs the migrations. If any of these fails before a migration is committed, it puts the previous code and build back. The running engine is not restarted.
4. Restarts the service and waits until a new process reports the new schema on `/connect`, and the new build if it has a stamp.
5. Prints the rollback command.

Running it again when up to date does nothing; `--force` rebuilds and restarts anyway. Old backups are not deleted for you.

**To go back**, run the printed command (`--rollback <backup folder>`). An older engine does not run on a newer database, so if the update ran migrations the database backup is restored too: tickets and changes saved since the update are lost from the engine, and kept only in a `before-rollback-*.dump` in that folder. If the update migrated a central database there is no automatic rollback, because other computers use it: see [Engine backup and restore](./ENGINE-BACKUP-RESTORE.md).

**More than one service on the same checkout** share one build, but the script handles one at a time; a `WARNING` names the others. The others get the new code at their next restart, and then migrate their own database without a backup. So update each one right after the first, with its label and settings file:

```sh
QUIBO_ENGINE_LABEL=LABEL QUIBO_ENGINE_ENV_FILE=/path/to/its/engine.env scripts/quibo-engine-update.sh
```

A rollback puts back the code for all of them. A service whose database was already migrated then does not start, so its database must be restored by hand.

Tested on macOS 15 with PostgreSQL 17, a temporary home folder, label and databases, and the `fake` runner. **Not tested:** the default label, the `orca` and `herdr` runners, and the full `pnpm install` in the service's checkout (the test installed only the engine's packages).

#### Linux container

See [docker/quibo-engine](../../docker/quibo-engine/README.md). **Not tested** for this guide.

## 3. Use it

Save the token to its own file and point the CLI at the engine:

```sh
(umask 077; sed -n 's/^QUIBO_ENGINE_TOKEN=//p' ~/quibo-engine/engine.env > ~/.quibo-engine-token)
export QUIBO_ENGINE_URL=http://127.0.0.1:7741
export QUIBO_ENGINE_TOKEN_FILE="$HOME/.quibo-engine-token"
alias quibo-engine="node $PWD/src/packages/quibo-engine/dist/cli/main.js"

quibo-engine project add "My project" --folder /path/to/project
quibo-engine create "My first ticket" --body "What to do"
quibo-engine list
quibo-engine machines
```

`create` only creates: the ticket waits for Launch, whether it comes from the app, this CLI or the MCP tool `ticket_create`. `quibo-engine launch 1` runs a ticket now and prints its status. `create --launch` (`launch: true` in `ticket_create`) does both; if the launch is refused, the ticket still exists and waits, and the answer says so. An organisation with **Auto-start** on starts every new ticket by itself. To run a done, cancelled or needs-owner ticket again, reopen and launch it in one step:

```sh
quibo-engine launch 1 --reopen --reason "The fix missed Windows"
```

If the previous run has not let go of the ticket yet, `launch` waits up to 30 seconds. After that it says the ticket is queued and which run it is waiting for.

An agent that hands out tickets, such as a Lead, is not told when they end. It has to wait for them:

- `quibo-engine follow 1` prints what happens to a ticket, its messages included, and ends once the ticket is done, cancelled, blocked or needs a person. An agent can run it in the background and read the end.
- The MCP tool `ticket_wait` does the same for up to 20 tickets. It answers after 50 seconds at most, and then has to be called again. `ticket_comment` writes a message on a ticket.

For the desktop app (not tested for this guide), open the Quibo factory plugin settings and set **Engine URL** to `http://127.0.0.1:7741` and **Engine token file** to the file above.

### Approvals and Run agents

Only a person can approve or reject work and change machines. A workflow's [person steps](ARCHITECTURE-ORG-LAYERS.md#workflow-steps) also need the owner role. Your computer's token counts as a person while **Run agents** is off. Turn it on and agents can read that token, so keep a second one somewhere agents cannot reach:

```sh
quibo-engine machine add laptop
quibo-engine token issue laptop
```

## 4. Central database (optional)

Use this to share projects between computers. Each computer keeps a local copy and syncs with one central database every few seconds.

1. Create the central database as in step 1, on a server every computer can reach. Configuring PostgreSQL for network access is not covered here.
2. On each computer, create a **new, empty** local database. A database you already used gives `Only an empty database can become a local copy`, and its projects and tickets are not moved to the central one.
3. Add the central URL to the settings file, keep `QUIBO_ENGINE_DSN` on the new local database, and restart the engine:

   ```sh
   QUIBO_ENGINE_CENTRAL_DSN=postgres://quibo:PASSWORD@HOST:5432/quibo
   ```

4. A new local database gets a new token: repeat the `sed` command from step 3.

Good to know:

- The first start needs the central database. After that the engine also starts while it is unreachable.
- A ticket not yet synced shows a temporary number such as `#-1`; the central database gives it the real one. Other computers see it about 10 seconds later.
- Create projects and members in the central database, not in the local copy.
- After updating Quibo, start a computer that connects as the database owner first: a member login cannot upgrade the central database. Until then, a member's engine does not start. It logs that the database owner needs to update first, shows the same reason in the app for a minute, then exits so its service restarts it and tries again.

## 5. Members and logins

This needs the central database. On the owner's computer, add a member, then invite them:

```sh
quibo-engine member add Sam member
quibo-engine member invite Sam
quibo-engine members
```

Roles are in [organizations and roles](./ORGS-AND-ROLES.md). An owner or admin can invite; only an owner can invite an owner. `member invite` prints a `login` and `code` once: send them to the member privately. The code works once and expires after 72 hours (`--hours`, up to 168). The database stores only its hash, and the login can see nothing until the code is redeemed. To replace an expired or lost invite, or a lost password, run `quibo-engine member invite Sam --reset`.

`quibo-engine member login Sam` still creates a permanent password directly, for your own computers or a cloud runner.

The member follows steps 1 to 3 on their computer, with a new local database and this central URL:

```sh
QUIBO_ENGINE_CENTRAL_DSN=postgres://LOGIN:CODE@HOST:5432/quibo
```

On its first start the engine redeems the code, chooses a new password and saves it in the settings file. Do not put the code back: if `QUIBO_ENGINE_CENTRAL_DSN` is still exported in your shell, unset it before reinstalling the service, or the used code overwrites the saved password.

Members can use the shared projects, but only an owner or admin can add projects or members.

## 6. Budgets

An owner or admin sets budgets with `budget set global`, or `budget set project|machine|ticket <name>`. `--limit` and `--tiers` are amounts you choose, and the tiers are the warning levels:

```sh
quibo-engine budget set global --limit 10 --tiers 5,8
quibo-engine budgets                    # shows the amount spent too
```

Budgets on your own computers are soft: they warn but do not block work. Only cloud machines are stopped at the limit.

There is no default budget: until someone sets one, no ticket is held back, whatever it costs. Runs through the Orca runner used to count as 0 and now count at their real cost, so a limit set earlier can be reached much sooner than before. On a cloud machine that sends the ticket to `needs-owner` with "The … budget is used up", also in the middle of a run. A [goal](./GOALS.md) can turn **Off track** for the same reason.

### Tokens and cost per agent session

Every agent session of the Orca and Herdr runners is stored in `session_usage`, one row per model: ticket, claim, step, machine, runner, agent, session id, model, input, output, cache read and cache write tokens, cost, and times. Prompts, replies and file contents are never stored.

- The numbers come from Claude's own transcript of the session the runner started, subagents included. The Orca runner asks the app which session runs in its pane, so a profile folder other than `~/.claude` works too. The Herdr runner looks in `CLAUDE_CONFIG_DIR`, or `~/.claude` without it.
- Cost is in **US dollars** at Anthropic's API list prices, and nothing is converted. On a subscription it is what the tokens would have cost, not what you pay.
- What cannot be read is stored as unknown with a reason, never as 0: `no-session`, `no-transcript`, `no-usage`, `unreadable`, `other-agent` (only Claude is read) or `no-price`. Unknown cost adds nothing to spend, so budgets count only the known part.
- A session is counted once, when its run ends. Work a person continues in the same terminal afterwards is not added. Runs from before this version are not filled in.
- An agent on a remote host leaves its transcript there, so its usage is `no-transcript`.

`budget.usage` on the engine API returns totals `by` `ticket`, `model`, `agent` or `week` (weeks start on Monday, UTC), optionally for one `ticketId` and between `from` and `to`. `unknownSessions` says how many sessions the totals leave out in whole or in part. Whoever can read spend can read it; a cloud runner only for the ticket it holds.

## Pull request facts per ticket

The engine keeps one row per ticket in `ticket_facts`, and `tickets.list` returns it as `facts`. It asks GitHub through the `gh` login the reconciler already uses. Null always means unknown, never "no" or 0.

| Fact                           | Meaning                                                                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sourceUrl`                    | The card or issue, given when the ticket is created: `create --source <https link>`, or `sourceUrl` in the API and the MCP tool. Never guessed from the text                          |
| `branch`                       | The pull request's branch, or the ticket's own when it has none                                                                                                                       |
| `prNumber`, `prUrl`, `prState` | The ticket's current pull request: open, draft, merged or closed                                                                                                                      |
| `ciState`, `ciUrl`             | All checks on its last commit as one result, and the GitHub Actions run that decided it                                                                                               |
| `previewUrl`                   | Where GitHub says the last commit of the open pull request is deployed: the newest successful deployment outside production with an `https` address. Null once it is merged or closed |
| `ciFirstPassed`                | Whether the first commit whose `pull_request` workflows all finished passed them, before any re-run. A commit whose run was cancelled does not count                                  |
| `reviewRounds`                 | How many versions (commits) of the pull request someone other than its author reviewed. Several reviews of one commit are one round                                                   |
| `mergedAt`                     | When it was merged                                                                                                                                                                    |
| `revertedBy`                   | The merged pull request that GitHub's **Revert** button made for it. Null means none was found: a revert made with git is not seen                                                    |
| `checkedAt`                    | When GitHub last answered. With it set, a null `prNumber` means there is no pull request                                                                                              |

Only tickets that ran in a project with a GitHub repository are read, during the reconciler's pass (every 5 minutes, `reconciler.intervalMs`). Listing tickets never calls GitHub. Each computer's engine reads for itself:

- An open ticket or pull request: once per pass while it changed in the last 7 days, then once an hour.
- A finished ticket with no pull request, or with checks still running: once an hour for 7 days. After that, and once a pull request is merged or closed with its checks done, never again.
- Reverts: one search per repository an hour.
- At most 20 tickets per pass, and a repository is left alone for the rest of the pass after 3 failures. A ticket takes one `gh` call when its pull request is known and up to three otherwise, plus one for the preview and the review threads while it is open (one more per 100 threads), plus one to three (and one per re-run) until its first CI result is known.

The last commit, its failed checks, the reviews that request changes and the open threads are stored next to these facts for the [workflow steps](ARCHITECTURE-ORG-LAYERS.md#workflow-steps) that wait for GitHub. `tickets.list` does not return them.

When GitHub cannot be reached, the last known facts stay. A cloud runner records facts only for the tickets it holds, and no reverts. An engine owned by a viewer records none; it cannot hold a ticket either.

`tickets.outcomes` on the engine API returns one row per done ticket, optionally only those done since `from`: these facts, when a machine first claimed it, when it was last set to done, and the agents, models and cost of its sessions. It only reads the database. A cloud runner cannot call it.

## Evaluate done tickets

`evaluations.start` on the engine API starts an agent that checks how well a done ticket's merged pull request follows its text. It answers at once; the result comes with `tickets.outcomes`. Only a person who may change tickets can call it. Set the options in `QUIBO_ENGINE_OPTIONS`; these are the defaults, and `model` has none:

```json
{
  "evaluations": {
    "automatic": false,
    "command": "claude",
    "timeoutMs": 300000,
    "maxCostPerRun": 0.5,
    "maxCost": 3,
    "budgetWindowHours": 24,
    "maxDiffChars": 150000
  }
}
```

- **Automatic:** with `automatic` on, the engine also evaluates each ticket that becomes done while it runs, once GitHub says its pull request is merged. It looks once a minute and tries each ticket once, on the machine that last worked on it. Tickets done before the engine started are never evaluated on their own.
- **Limits:** as for [triage](TRIAGE.md#limits), each run passes `--max-budget-usd` (`maxCostPerRun`), and none starts when the spend of the last `budgetWindowHours` plus a full run would go over `maxCost`. A run that is at work, or ended without saying what it cost, counts as `maxCostPerRun`. The amounts are US dollars.
- **Spend:** the cost is recorded as ordinary spend on the ticket and the engine's machine, so your budgets count it. It is not part of the ticket's cost in **Costs** or **Self-evals**, which cover its work sessions.
- **Safety:** the agent is headless Claude Code with no tools. It gets the ticket, comments and diff on stdin as untrusted data, and the engine keeps only the agreed fields of its answer. An evaluation never changes the ticket or adds a comment.
- **Stored:** `ticket_evaluations` keeps every result with its merge commit, model and cost, and syncs between linked databases. The newest one is shown. The ticket's history gets `evaluation.started`, `finished`, `failed` and `refused` events.

The pull request is read with `gh`, as for the facts above.

## Link tickets of one change

A change that needs a pull request in several repositories takes one ticket per app. Link them, and the ticket view shows the others with their app, status and pull request:

```sh
quibo-engine link 12 13
quibo-engine unlink 12
```

An agent with the engine's MCP server uses `ticket_link`. Linking only groups: each ticket keeps its own workspace, workflow and approvals, and starts and ends on its own. A ticket is in one group; one that is linked to others already has to be unlinked before it joins another group.

## Lessons of done tickets

When a ticket is done, the engine can write for the lead what it teaches: what cost time, what was missing, and what would have prevented it. It appends one entry to the organisation's lessons file. Set the file in the `QUIBO_ENGINE_OPTIONS` of that organisation's engine; without it nothing is written or spent:

```json
{ "lessons": { "file": "/path/to/org-config/knowledge/lessons.md" } }
```

- The path is absolute, on the engine's computer. The folder has to exist; the file is created. The engine only appends: a person or the lead commits the file and moves what matters into the rules.
- It looks once a minute and tries each ticket once, on the machine that last worked on it. Tickets done more than an hour before the engine started, and cancelled ones, get no entry. Neither does a ticket that taught nothing new.
- `command`, `model`, `timeoutMs`, `maxCostPerRun` (0.5), `maxCost` (3) and `budgetWindowHours` work as for [evaluations](#evaluate-done-tickets), with their own budget. The cost counts as spend on the ticket.
- The agent is headless Claude Code with no tools. It gets the ticket, its comments and its history as untrusted data. The engine keeps three lines of plain text and removes secret-looking values.
- The ticket's history says whether a lesson was added, skipped, refused or failed.

## Back up and restore

See [ENGINE-BACKUP-RESTORE.md](./ENGINE-BACKUP-RESTORE.md).

## Common errors

| Message                                                    | What to do                                                                 |
| ---------------------------------------------------------- | -------------------------------------------------------------------------- |
| `... must be owned by you with mode 600`                   | `chmod 600` the settings file                                              |
| `env file: QUIBO_ENGINE_DSN is required`                   | Add `QUIBO_ENGINE_DSN` to the settings file                                |
| `connect ECONNREFUSED ...`                                 | PostgreSQL is not running there; check host and port                       |
| `password authentication failed for user ...`              | Fix the password in the URL (or the member login was replaced)             |
| `database "..." does not exist`                            | Create it (step 1)                                                         |
| `listen EADDRINUSE: address already in use ...`            | An engine is already running, or set `QUIBO_ENGINE_PORT`                   |
| `offline: No Quibo engine answered at ...`                 | Start the engine; check `QUIBO_ENGINE_URL`                                 |
| `invalid: Set QUIBO_ENGINE_URL and QUIBO_ENGINE_TOKEN ...` | Run the `export` lines in step 3                                           |
| `unauthorized: A valid token is required`                  | Copy the token again (step 3)                                              |
| `forbidden: Only an owner or admin can ...`                | Your role does not allow it                                                |
| `forbidden: Creating logins needs CREATEROLE ...`          | Give the database role `createrole` (step 1)                               |
| `Only an empty database can become a local copy: ...`      | Point `QUIBO_ENGINE_DSN` at a new database (step 4); data is not moved     |
| `[sync] central sync failed (...)` in the log              | The central database is unreachable or refused the login; work stays local |
| `Database versions differ; update Quibo`                   | Update Quibo on this computer                                              |
| `The database owner needs to update first. ...`            | Start an owner's updated computer, then restart this one                   |
