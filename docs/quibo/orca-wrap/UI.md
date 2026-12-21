# Orca wrap: UI proposal

> All images below are **proposal mockups, not the built app.**

Layout kept from the approved direction: layout B (Command Deck), All Machines view, terminal-style Fleet Tree, org rail always visible (also inside Settings), dark theme. Switching orgs in the left rail (`QB` / `LH`) switches the scoped Orca profile (`qb-personal` / `lh-prod`), showing only that org's Bots (`SOUL.md`/`MEMORY.md`), automations, Claude quota, and Needs-you gates.

## Home: Control room (layout B, Command Deck)

![Home: Control room (layout B, Command Deck) (proposal mockup)](./screens/01-home-command-deck.png)

*Proposal mockup, not the built app.* Needs you, running agents and LH Lead Bot on Mac mini and MacBook, Notion sprint, per-org Orca automations, fleet health and Claude weekly quota.

## Needs you: signed human gates mirrored to Slack

![Needs you: signed human gates mirrored to Slack (proposal mockup)](./screens/02-needs-you.png)

*Proposal mockup, not the built app.* Merge gate, spec gate and agent question, stored as RBAC-signed approvals in Postgres (replacing Orca Bot's full-access default).

## Tasks: Notion board + per-type flow detail

![Tasks: Notion board + per-type flow detail (proposal mockup)](./screens/03-tasks-ticket-flow.png)

*Proposal mockup, not the built app.* Tickets by type (feature, bugfix, chore) with the step pipeline, lease, worktree and spend.

## All Machines and Agents: Fleet Tree by org and ticket

![All Machines and Agents: Fleet Tree by org and ticket (proposal mockup)](./screens/04-all-machines-fleet-tree.png)

*Proposal mockup, not the built app.* Terminal-style tree across Mac mini and MacBook showing the LH Lead Bot and per-ticket workers, live session with `agent-hooks`, and ticket context.

## Automations: per-org cron and webhooks run by Orca

![Automations: per-org cron and webhooks run by Orca (proposal mockup)](./screens/05-automations.png)

*Proposal mockup, not the built app.* Org-scoped triggers in `lh-prod`: Notion watcher, GitHub PR/CI webhook, lease sweep and daily summary, with run history.

## Accounts and quotas: Orca auto-switch + Quibo org caps

![Accounts and quotas: Orca auto-switch + Quibo org caps (proposal mockup)](./screens/06-accounts-quotas.png)

*Proposal mockup, not the built app.* Per-profile Claude quotas (LH vs personal) with Orca's native auto-switch reused, plus Quibo Postgres budget caps.

## Settings and Org: org rail always visible

![Settings and Org: org rail always visible (proposal mockup)](./screens/07-settings-org.png)

*Proposal mockup, not the built app.* Org RBAC (least privilege by default), isolated Orca profile (`lh-prod`), wrapped `orcad` over Tailscale, and integrations. Settings covers the app sidebar, not the org rail.
