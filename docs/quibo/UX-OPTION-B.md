# Quibo UX — Option B (approved 2026-12-20)

Approved by Omar on 20 Dec 2026, 21:58 Europe/Madrid. Source: proposal Page "Quibo UX proposal", option B.

## Layout

    +----+----------------+--------------------------+-------------+
    |Org |  Sidebar       |  Centre screen           | Right bar   |
    |sw. | (per icon)     |  (per icon)              | (contextual,|
    +----+                |                          |  only when  |
    |Rail|                |                          |  something  |
    |7   |                |                          |  selected)  |
    |icons  ...           |                          |             |
    |    | app status dots|                          |             |
    +----+----------------+--------------------------+-------------+

- Keep today's Orca icon rail (7 icons). Nothing removed from the rail.
- Org switcher at the top-left (Slack/Notion style). The existing org pill moves there. Lists orgs + "Add org". Switching orgs changes tickets, bots and the Needs-you count.
- Each rail icon owns a distinct sidebar and centre screen (no two icons show the same sidebar).
- Right bar shows details only when an item is selected.
- "Projects" is relabelled "Projects (repos)".
- Connected-app status dots (Notion, GitHub, Slack) at the bottom of the sidebar.

## Per-icon table

| Icon                         | Sidebar                                                              | Centre                                                                | Status                                                     |
| ---------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------- |
| Workspaces (layers)          | Projects (repos), worktrees, Bots                                    | Terminal or bot chat                                                  | Exists; add Bots group + label                             |
| Activity (bell)              | Alert filters with counts                                            | Alerts feed                                                           | Feed exists; filters/counts new                            |
| Factory (folder)             | Saved views, source filter, repo filter, workflows                   | Tabs: Needs you, Pipeline, Board, Workers, Goals, Org, Insights, More | Board/Workers/Goals exist; Pipeline, Insights, sidebar new |
| External tasks (list)        | Sources: Notion, GitHub, Jira, Linear                                | Items with "Import to Factory"                                        | Partly exists; Notion sync new                             |
| Automations (calendar-clock) | Grouped by Schedule, Event, Webhook                                  | Config + run history                                                  | Exists; grouping/history new                               |
| More (...)                   | Artifacts, Skills, Plugins, Mobile                                   | Selected page                                                         | Exists                                                     |
| Settings (gear)              | Account, Org, Members, Connected apps, Machines, Budgets, Appearance | Settings form                                                         | Partly exists; reorganised                                 |

## New Factory pieces

- **Pipeline tab**: one row per ticket with phase dots, then PR, CI, Review, Merged columns.
- **Insights tab**: Costs, Issues, Evals, Traces, Health. Build Traces + Costs first (Claude Code OpenTelemetry), then Issues, then Evals + Prompts.
- **Ticket page tabs**: Overview | Timeline | Trace.
- **Notion as source of truth**: connector sync of Notion tasks onto the Kanban, plus native tickets for users without a tracker.

## Build order

1. Per-icon distinct sidebars
2. Org switcher top-left
3. Pipeline tab
4. Notion connector sync onto the Kanban
5. Right-bar context
6. Insights: Traces + Costs
7. Ticket page Timeline / Trace tabs
8. Then: Insights Issues, Evals + Prompts; Activity filters; Automations grouping

Every PR includes headless screenshots using the fixtures from #269.
