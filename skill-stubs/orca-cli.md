# Orca CLI

This discovery stub loads the version-matched guide from the Orca executable used for this session.

For implicit use, confirm the current session runs in Orca before resolving the CLI.
An ordinary Orca terminal sets `TERM_PROGRAM=Orca` and a nonempty
`ORCA_TERMINAL_HANDLE`. Agent Teams removes `TERM_PROGRAM` and sets
`ORCA_AGENT_TEAMS_LEADER_PANE` for both the leader and each teammate.
Use these signals only in the pane's own launch environment. Values copied
from another terminal do not establish where this agent runs.
If their origin is unclear, check which terminal host owns the agent's interactive
shell. If you cannot establish that, treat the terminal context as unknown.
A chat can have `ORCA_STRUCTURED_SESSION` instead. Tool shells can drop launch
variables. If the context is unknown or standalone, use the current agent's tools
unless the user invokes this skill directly or explicitly asks to use Orca.

<!-- shared: resolver -->

## Load the version-matched guide before running Orca commands

```text
ORCA skills get orca-cli
```

<!-- shared: no-guessing -->
