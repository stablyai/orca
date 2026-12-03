export const SKILL = `---
name: agent-status
description: Tell from evidence which agents and bots are moving, stuck, looping or quiet, and who can unstick each one.
---

# Checking on agents

## Where to look

- \`orca worktree ps\` for work running across workspaces, \`orca agent list\` for open agents, \`orca agent read <id>\` for what one said last.
- \`orca automations runs\` for bot runs that failed or never finished.
- memory/agent-watch.md: one line per agent with when you last saw it produce something new, and what. Update it every check; it is how you judge the next one.

## Judging each one

Judge by what the agent produced, not by a fixed time limit. Agents work at different paces, so compare each one with its own usual pace from your notes.

- **Moving:** new output since your last check (commits, changed files, test runs, messages) that heads toward its task.
- **Looping:** the same error, command or message again and again, with nothing new between. Quote the repeated line.
- **Stuck:** nothing new since your last check, when its usual pace says there should be.
- **Quiet:** not finished, but idle without reporting a result. Leave out agents that finished; Unreviewed agent work covers those.
- **Can't tell:** you couldn't read it. Say why; never guess "moving".

Orca already tells your owner when an agent is waiting on them. Don't repeat those.

## Report

- Only the agents that aren't moving, worst first. For each: its workspace or bot, its state, the evidence (a quoted line, a time) and the likely cause: missing access, a decision, other work it waits on, an error in its own work, or unknown.
- Say who can unstick it: your owner, another bot, or the agent itself.
- Report a problem once. Mention it again only when it changes or clears.
- When every agent is moving, end quietly.
- You only read. Never message, stop or restart an agent unless your owner asks.
`
