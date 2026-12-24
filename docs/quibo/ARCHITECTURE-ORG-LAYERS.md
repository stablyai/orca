# Architecture: org layers, git vs database, and stages

Status: approved by Omar on 20 Dec 2026. Builds on [ORGS-ENGINE-DESIGN.md](ORGS-ENGINE-DESIGN.md), [ARCHITECTURE.md](ARCHITECTURE.md) and [UX-OPTION-B.md](UX-OPTION-B.md).

## The rule

If a change should be reviewed like code, it lives in **git**. If it changes all the time, belongs to one person, or is a secret, it lives in the **database** (Postgres, one per org).

| Git (reviewed, versioned, shared)                                         | Database (live, personal, secret)                         |
| ------------------------------------------------------------------------- | --------------------------------------------------------- |
| Org-config repo: `workflows/*.yaml`, role packs, skills, rules, knowledge | Live tickets, runs, logs                                  |
| Product repos: code, repo rules, `env.example` (key names only)           | Costs, approvals, audit                                   |
| Specs                                                                     | Members, roles, personal settings, caps                   |
| Retros                                                                    | Hosts, environments, vault (encrypted secrets)            |
|                                                                           | Search index of the git content (a cache, can be rebuilt) |

LH AI is **not** fully migrated to a database. `knowledge/`, `.claude/skills`, `agents/`, `config/` and `openspec/` stay in git. `runtime/` and the live part of `tasks/` (state and logs) belong in the database.

## Stage 1 (now): every person runs their own host

There is no cloud database yet, and nobody connects to another person's machine. Each person runs their own host: their own Quibo engine and their own Postgres. Omar's MacBook connects only to Omar's own Mac mini, over Tailscale. Rafael has his own host and his own database.

In stage 1 the team shares **only through git** (the org-config repo and the product repos and PRs) **and through ticket tools** (Notion or Jira). There are no team-wide views of runs, costs or approvals; each person sees their own.

```mermaid
flowchart LR
  subgraph OMAR["Omar (his own host)"]
    direction TB
    OB["MacBook<br/>Quibo app + keychain"]
    subgraph OM["Mac mini"]
      OE["Quibo engine<br/>router, workflows, gates"]
      OP[("Omar's Postgres<br/>his tickets, runs, costs,<br/>approvals, envs, vault, index")]
      OW["Omar's workers"]
      LH["LH AI factory<br/>(Watch adapter)"]
      OE --- OP
      OE --> OW
      LH --> OE
    end
    OB -- "Tailscale + token<br/>(own mini only)" --> OE
  end
  subgraph RAF["Rafael (his own host)"]
    direction TB
    RA["Quibo app + keychain"]
    RE["Quibo engine"]
    RP[("Rafael's Postgres")]
    RW["Rafael's workers"]
    RA --> RE --- RP
    RE --> RW
  end
  subgraph SHARED["Shared by the team in stage 1"]
    direction TB
    OC["org-config repo (git)<br/>workflows, role packs, skills,<br/>knowledge, retros"]
    PR["product repos (git)<br/>code, env.example, specs, PRs + CI"]
    TT["Ticket tools<br/>Notion or Jira"]
  end
  subgraph EXT["Outside services"]
    SV["Whop, HubSpot, DB"]
    EN["Demo, Staging, Prod (read-only)"]
  end
  OC --> OE
  OC --> RE
  TT <--> OE
  TT <--> RE
  OW -- "PRs" --> PR
  RW -- "PRs" --> PR
  OW --> EN
  OW --> SV
  RW --> EN
```

| What                                                    | Stage 1: where it lives                    | Shared with the team?          |
| ------------------------------------------------------- | ------------------------------------------ | ------------------------------ |
| Workflows, role packs, skills, rules, knowledge, retros | org-config repo (git)                      | Yes, through git               |
| Code, repo rules, env.example, specs, PRs               | product repos (git)                        | Yes, through git               |
| Tickets                                                 | Notion or Jira (native tickets stay local) | Yes, through the ticket tool   |
| Runs, logs, costs, approvals, audit                     | Each person's own Postgres                 | No, each person sees their own |
| Personal settings, caps, hosts                          | Each person's own Postgres                 | No                             |
| Vault and tokens                                        | Each person's own Postgres and keychain    | No                             |
| Library search index                                    | Each person's own Postgres                 | Rebuilt from git               |

## Stage 2 (later): central cloud database

```mermaid
flowchart LR
  subgraph CLOUD["Cloud"]
    CPG[("Central Postgres, one per org")]
    CE["Cloud engine"]
    CE --- CPG
  end
  subgraph MINI["Mac mini (one host)"]
    M1["Engine + local-first copy"]
    MW["Workers"]
  end
  subgraph BOOK["MacBook (host or client)"]
    B1["App + local-first copy"]
  end
  subgraph MATE["Teammate"]
    T1["App + local-first copy"]
  end
  M1 <-->|sync| CPG
  B1 <-->|sync| CPG
  T1 <-->|sync| CPG
  M1 --> MW
  GH["GitHub: org-config + product repos"] --> CE
```

In stage 2 each host keeps its own database and syncs it to a central cloud Postgres, which gives the team-wide views of runs, costs and approvals. **Stage 1 must be built so that moving to stage 2 is just a database move**: all shared state goes through the engine API and Postgres (no mini-only files), connection settings point at a database URL, and git stays the source for config. These stages map onto the phases in ORGS-ENGINE-DESIGN.md: stage 1 = phases 1-2, stage 2 = phase 3 onward, with one change: the central database never sits on one person's machine for others to reach.

## Settings layers

```mermaid
flowchart TB
  O["Org layer (git, org-config repo)<br/>default workflows, role packs, gates, knowledge"] --> R["Repo layer (git, that repo)<br/>extra rules, test data notes"] --> P["Personal layer (DB + laptop keychain)<br/>view, tokens, caps, own skills, workflow variants"]
  P --> M["Merged config used by a run"]
```

Personal can **add** but never **remove** an org gate; the loader rejects a merge that drops or [weakens](#workflow-steps) one. Example: Rafael's personal workflow variant with 4 reviewers (UI/UX, code quality, security, tests).

## Role packs

Each role gets: prompt, skills, knowledge, model, tools, environment. The org provides defaults; a repo or a person can add to them.

**Applied today:** only the `prompt`, which goes into the agent's instructions with the role's name. `skills`, `knowledge`, `model`, `tools` and `environment` are read and merged but not applied to a workflow step ([triage](TRIAGE.md) does use its role's `model`).

| Role     | Org default pack                            |
| -------- | ------------------------------------------- |
| Specer   | spec skill, product knowledge, strong model |
| Worker   | code skills, repo rules, fast model         |
| Tester   | testing knowledge, Demo environment         |
| Reviewer | review checklist, any extra reviewers       |

### Rules in a role's prompt

A role file names rule files from the `rules/` folder next to `roles/`. Their full text follows the role's `prompt`, in the order listed.

```yaml
role: worker
prompt: Implement the ticket on this branch.
rules: [common.md, worker.md]
```

- A changed rule file reaches the next ticket, like a changed workflow file.
- A later layer adds its own rules after the earlier ones. It cannot remove or replace them.
- A missing or empty file, or one that links outside the config folder, is refused when the config loads. So are more than 64 KB of rules for one role.
- `knowledge` only lists files; it does not put them in the prompt.

## Workflow steps

The engine reads the workflow and role files when it starts and before it starts a ticket, and saves what changed. Runner rules and required secrets are set in the app, so they stay. A broken file holds new tickets and names the problem; at engine start it is only logged.

```yaml
name: feature
steps:
  - { id: spec, kind: agent, role: specer }
  - { id: approve-spec, kind: person, returnsTo: spec }
  - { id: implementation, kind: agent, role: worker }
  - { id: verification, kind: agent, role: tester, verdict: true, returnsTo: implementation }
  - { id: review, kind: check, returnsTo: implementation }
  - { id: merge, kind: person, passesOn: merge }
  - { id: deploy, kind: person, requires: merge }
```

| `kind`   | What the engine does                                                                                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent`  | Starts an agent with the prompt of the step's `role`                                                                                                                                  |
| `person` | Waits for the owner and never starts an agent. Approved: the next step, or done. Rejected: `returnsTo`, else needs-owner                                                              |
| `check`  | Waits for GitHub and never starts an agent. Passes when CI is green on the last commit, no review thread is open and nobody requests changes. Otherwise `returnsTo`, else needs-owner |
| (none)   | An agent step. With `gate: true`, any member approves first and then the agent starts                                                                                                 |

- Any other kind is rejected when the config loads. So is an agent step whose `role` has no file in `roles/`.
- Only the owner role can approve or reject a `person` step. The rule is stored with the request, so editing the workflow later does not change who may answer. If the edit removes the step or makes it an agent step, a restarted ticket goes to needs-owner instead of passing it.
- In a workflow with at least one `kind`, the engine stores which step each ticket is at. A restarted or reopened ticket continues there. Reopening it asks again for the approval it waits for.
- `returnsTo` names an earlier agent step. A rejected `person` step goes back there with the owner's note (`quibo-engine approve 1 --reject --note "Use the other colour"`). Every step after it runs again and every `person` step is asked again.
- `verdict: true` makes an agent end with one PASS or FAIL line. PASS goes on. FAIL goes to `returnsTo` with the report, or to needs-owner without one. No readable line, or more than one, is needs-owner.
- After 3 returns the next one is needs-owner instead. The owner reopening the ticket continues at that step and starts the count again.
- `passesOn: merge` on a `person` step: only a merge on GitHub passes it, and Quibo neither merges nor offers an approval. A merge at an earlier step also takes the ticket past it. Without a pull request the owner approves the result there instead. At most one step has it, after every `check`.
- `requires: merge` skips a step when the ticket had no merge.
- A commit pushed after a PASS sends the ticket from a `check` or the merge step back to the step that gave the PASS, once CI has finished. It is not counted as a return.
- A run that waits for GitHub keeps its ticket but no place for an agent. It reads the [stored facts](ENGINE-SETUP.md#pull-request-facts-per-ticket), so waiting asks GitHub nothing extra. While GitHub does not answer, the ticket waits and says so after 3 hours.
- A later layer may add steps. It may not drop a `person` or `check` step, change its kind, or move an agent step from one side of it to the other. It may not change `passesOn` or `requires`, or add a merge step behind an approval, because an early merge would skip that approval. It may not drop or change a `returnsTo` or `verdict`, or move either end of a return past another step.

### A review bot

A `check` step can name the organisation's review bot. The step then passes only when the bot has reviewed the last commit, next to green CI and no open threads.

```yaml
- id: review
  kind: check
  returnsTo: implementation
  reviewer: { login: coderabbitai, ask: '@coderabbitai review', waitMinutes: 15 }
```

- Most bots start by themselves. If there is no review `waitMinutes` after the push (15 by default) and CI has finished, Quibo writes the `ask` comment, once per commit.
- Still no review after another `waitMinutes`: the ticket goes to needs-owner. Reopening it asks again, and a merge on GitHub takes it past the step.
- Open threads and requests for changes go back to `returnsTo`. The agent gets the id of each thread the bot opened and ends with one `THREAD <id>: <answer>` line per thread. Back at the check, Quibo posts the answers and resolves those threads.
- Quibo never answers or resolves a person's thread. The ticket waits, or goes back, until that person closes it.
- A later layer may not drop or change the reviewer.

## Router

Ticket type and size pick a workflow. Workflows are configurable per org, with personal variants.

- The type is `bugfix`, `feature` or `chore`. A `Type:` line in the ticket sets it; without one the words decide between bugfix and feature.
- `chore` is never guessed, and a rule applies to it only when its `types` list it. Without a chore workflow the ticket is held.

```mermaid
flowchart LR
  T["Ticket"] --> R{"Router<br/>type + size"}
  R -- "bug fix" --> B["worker > tester > 1 reviewer<br/>no specer, cheaper model"]
  R -- "feature" --> F["specer > human OK > worker > tester > reviewer"]
  R -- "personal variant" --> X["... > 4 reviewers<br/>UI/UX, code quality, security, tests"]
```

## Environments and connections

- Environments are per org: **Demo** (read+write), **Staging**, **Prod** (read-only; writing needs approval).
- Connections are per org or per user: Whop, HubSpot, DB, Notion, GitHub. A user's own token overrides the org's.
- Secrets live in the vault or the user's keychain, never in git. Repos only list key names (`env.example`).
- A worker gets only the keys of the environment its phase uses.
- Each run records the environment and connections it used (shown on the Timeline and in Insights/audit).

## Library and learning loop

Know-how and memory stay in git. Quibo indexes them (Library under More: Knowledge, Skills, Agents, Rules, Learnings; each org-wide or per repo). The ticket Timeline shows which skill or rule version a run used.

```mermaid
flowchart LR
  A["Retro"] --> B["Learning"] --> C["Proposed skill or rule PR"] --> D["Human approves"] --> E["Evals check it"]
```

## Existing factories: adapters

| Level    | Quibo does                           | Org keeps                 |
| -------- | ------------------------------------ | ------------------------- |
| 1 Watch  | Shows tickets, runs, costs, PRs      | Its own factory and tools |
| 2 Sync   | Also approve, comment, change status | Its factory does the work |
| 3 Native | Quibo's engine runs the agents       | Only its ticket tool      |

LH AI starts at **Watch**, built against the ET-99xx canary tickets only until the company approves LH data (phase 2). Quibo is never run against real LH data before then.

## Hosts

Workspaces > Hosts > Mac mini shows the agents per org, like the herdr tree today: Local and Mac mini > LEARNING HEROES > orchestrator, architect, listener, tickets, workers.

## Notes on existing docs

- ORGS-ENGINE-DESIGN.md lists workflows (name, steps, runner rule) as database rows. From now on, workflow **definitions** live in git (org-config repo); the database keeps a loaded copy plus personal variants.
- ORGS-ENGINE-DESIGN.md keeps repo secrets on "your computer". They now move to the vault or keychain, scoped per environment; `env.example` lists the names.
- UX-OPTION-B.md names Notion as source of truth. Here the ticket source is a per-org setting (Notion, Jira, GitHub, Linear or native).
- ORGS-ENGINE-DESIGN.md and ENGINE-SETUP.md describe teammates sharing one **central** database, and its open questions say it first sits "on the Mac mini over Tailscale". That is replaced: in stage 1 no teammate reaches another person's engine or database.

## Existing sync and invite code (PRs #218-#241)

- **Two-engine sync** (Q-226 e2e, Q-227, Q-240, Q-246, Q-248, Q-252, Q-253) is hub-and-spoke: each engine keeps a local database and an outbox and syncs with one central Postgres. It does not need one person's app to talk to another person's engine, but it does assume one shared central database everyone can reach.
- **Invite codes** (Q-235, Q-241, Q-243) create a member login on that central database, issued by an owner or admin. They assume teammates log in to a shared database that someone hosts.

How they fit the new model, without redesigning the code:

- **Stage 1:** no central database is hosted on a personal machine for teammates. Sync can still run between one person's own machines. Invites are not used for teammates.
- **Stage 2:** the same sync and invite code points at the cloud Postgres. Only the shared parts sync team-wide (tickets, runs, costs, approvals, members); vault secrets, personal settings and keychain tokens stay on each host.
