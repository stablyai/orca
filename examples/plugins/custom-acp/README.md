# Custom ACP Setup

This plugin adds a small setup panel for Orca's built-in **Custom ACP** agent.

Enter the CLI executable path once. The plugin writes Orca's Custom ACP command override through
the host API. Chat, model discovery, model persistence, session restore, and Bot templates remain
owned by Orca's native Custom ACP implementation.

For StarFactory, enter the executable path such as `/Users/leo/.local/bin/star`. Orca's native
launcher adds `acp` for the bare `star` executable.

The plugin requires an Orca build that includes the `agent.configureCustomAcp` host method.
