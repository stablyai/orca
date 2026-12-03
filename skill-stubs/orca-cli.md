# Orca CLI

This discovery stub loads the version-matched guide from the Orca executable used for this session.

For implicit use, confirm the current session runs in Orca before resolving the CLI.
Look for Orca launch context for the current agent, such as `ORCA_TERMINAL_HANDLE`
for a terminal or `ORCA_STRUCTURED_SESSION` for a chat. Shells can inherit those
variables and tool subprocesses can lose them. Continue below only if the user
invoked this skill directly, explicitly asked to use Orca, or you confirmed
that the session is Orca-managed. Otherwise stop here and use the current agent's tools.

<!-- shared: resolver -->

## Load the version-matched guide before running Orca commands

```text
ORCA skills get orca-cli
```

<!-- shared: no-guessing -->
