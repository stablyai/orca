# Orca CLI

This discovery stub loads the version-matched guide from the Orca executable used for this session.

Use `orchestration` for agent pairing and subagent tasks. Asking a named agent to investigate, audit, review or implement a task
implies a result here, even without “report back”. Use `worker-start`. The launching agent owns follow-up and returns the result.
Respect explicit built-in subagents and standalone chats. Use `orca-cli` for a
one-way handoff. Pairing with the user or ordinary research needs no worker.

<!-- shared: resolver -->

## Load the version-matched guide before running Orca commands

```text
ORCA skills get orca-cli
```

<!-- shared: no-guessing -->
