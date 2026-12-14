import type { SlashCommandDescriptionCopy } from './native-chat-slash-command-descriptions'

export const ANTIGRAVITY_BUILTIN_SKILL_DESCRIPTIONS: SlashCommandDescriptionCopy = {
  'agy-customizations': {
    'Comprehensive guide and reference for the Antigravity Customization System. Use to explain how customizations work, their loading priority, discovery mechanisms, and to guide the creation of skills, rules, plugins, hooks, and MCP servers.':
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agyCustomizations',
          'Comprehensive guide and reference for the Antigravity Customization System. Use to explain how customizations work, their loading priority, discovery mechanisms, and to guide the creation of skills, rules, plugins, hooks, and MCP servers.'
        )
  },
  'antigravity-guide': {
    'Provides a comprehensive guide, quick reference, and sitemap for Google Antigravity (AGY), including the Antigravity CLI (agy), Antigravity 2.0, Antigravity IDE, Python SDK, slash commands, keybindings, and customizations (skills, rules, MCP, sidecars). Activate this skill when the user asks questions about how to use, configure, or customize Antigravity, AGY, the agy CLI, the Antigravity IDE, or Antigravity 2.0.':
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.antigravityGuide',
          'Provides a comprehensive guide, quick reference, and sitemap for Google Antigravity (AGY), including the Antigravity CLI (agy), Antigravity 2.0, Antigravity IDE, Python SDK, slash commands, keybindings, and customizations (skills, rules, MCP, sidecars). Activate this skill when the user asks questions about how to use, configure, or customize Antigravity, AGY, the agy CLI, the Antigravity IDE, or Antigravity 2.0.'
        )
  },
  automation: {
    'Interactive guide to design, create, verify, and troubleshoot scheduled background automations. Use this skill when the user wants to create an automated or recurring scheduled task (e.g. "summarize my emails every morning", "every Monday send me a to-do list") or diagnose why an existing scheduled automation missed or failed to deliver. Also triggered by the /automation slash command.':
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agyAutomation',
          'Interactive guide to design, create, verify, and troubleshoot scheduled background automations. Use this skill when the user wants to create an automated or recurring scheduled task (e.g. "summarize my emails every morning", "every Monday send me a to-do list") or diagnose why an existing scheduled automation missed or failed to deliver. Also triggered by the /automation slash command.'
        )
  },
  conversations: {
    'Manage local Antigravity conversations programmatically over HTTP+JSON: create a new conversation (with an optional initial prompt), list conversations, read conversation metadata and run state, rename, archive, pin, star, tag, or group conversations, and delete conversations. Use when the user asks to list, rename, pin, star, archive, delete, or start conversations, including the current one, or when a script, plugin, or automation needs to manage conversations outside of subagent tool calls.':
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agyConversations',
          'Manage local Antigravity conversations programmatically over HTTP+JSON: create a new conversation (with an optional initial prompt), list conversations, read conversation metadata and run state, rename, archive, pin, star, tag, or group conversations, and delete conversations. Use when the user asks to list, rename, pin, star, archive, delete, or start conversations, including the current one, or when a script, plugin, or automation needs to manage conversations outside of subagent tool calls.'
        )
  },
  document_deliverables: {
    "Produces and verifies spreadsheets (.xlsx), documents (.docx), slide decks (.pptx), and PDFs (.pdf). Use when creating, editing, or filling .xlsx, .docx, .pptx, or .pdf files. Don't use for plain Markdown, source code, JSON/CSV/YAML data files, or interactive HTML widgets.":
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agyDocumentDeliverables',
          "Produces and verifies spreadsheets (.xlsx), documents (.docx), slide decks (.pptx), and PDFs (.pdf). Use when creating, editing, or filling .xlsx, .docx, .pptx, or .pdf files. Don't use for plain Markdown, source code, JSON/CSV/YAML data files, or interactive HTML widgets."
        )
  },
  generative_ui: {
    'How to render rich interactive HTML widgets inline in the chat or as standalone artifacts. Use this skill when you want to show the user diagrams, data visualizations, interactive controls, educational walkthroughs, or any rich visual content beyond plain text and markdown.':
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agyGenerativeUi',
          'How to render rich interactive HTML widgets inline in the chat or as standalone artifacts. Use this skill when you want to show the user diagrams, data visualizations, interactive controls, educational walkthroughs, or any rich visual content beyond plain text and markdown.'
        )
  },
  'mcp-app-development': {
    "Build, package, and debug MCP Apps for Antigravity: MCP server tools whose results render as interactive UI in the conversation, in the side pane, or full-page from the sidebar. Use when adding a UI to an MCP tool, building or theming the app itself, packaging it as a plugin, or debugging an app that doesn't render or behave as expected.":
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agyMcpAppDevelopment',
          "Build, package, and debug MCP Apps for Antigravity: MCP server tools whose results render as interactive UI in the conversation, in the side pane, or full-page from the sidebar. Use when adding a UI to an MCP tool, building or theming the app itself, packaging it as a plugin, or debugging an app that doesn't render or behave as expected."
        )
  },
  'migrate-agent-settings': {
    "Migrates the user's MCP servers, skills, slash commands, subagents, and instruction files from other coding agents (Claude Code, Codex, Cursor, Gemini CLI) into one new Antigravity plugin. Use when the user wants to bring over, import, or migrate their setup or config from another agent or tool. Don't use for installing Marketplace plugins or authoring a new plugin from scratch (use the plugin skill).":
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agyMigrateAgentSettings',
          "Migrates the user's MCP servers, skills, slash commands, subagents, and instruction files from other coding agents (Claude Code, Codex, Cursor, Gemini CLI) into one new Antigravity plugin. Use when the user wants to bring over, import, or migrate their setup or config from another agent or tool. Don't use for installing Marketplace plugins or authoring a new plugin from scratch (use the plugin skill)."
        )
  },
  'migrate-workflows': {
    'Automatically migrate legacy workflows to modern skills across global and workspace configurations. Scans for existing workflows, creates target SKILL.md files, and safely archives old workflow files.':
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agyMigrateWorkflows',
          'Automatically migrate legacy workflows to modern skills across global and workspace configurations. Scans for existing workflows, creates target SKILL.md files, and safely archives old workflow files.'
        )
  },
  swarm: {
    "(Preview & Quota Heavy) Run a swarm: several agents working in parallel on one task, each in its own conversation, collaborating through a shared message board. Use when the work splits into pieces that can be done at the same time, or when a second pair of eyes should check the first pair's work.":
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agySwarm',
          "(Preview & Quota Heavy) Run a swarm: several agents working in parallel on one task, each in its own conversation, collaborating through a shared message board. Use when the work splits into pieces that can be done at the same time, or when a second pair of eyes should check the first pair's work."
        )
  },
  'permissioned-github': {
    'Guidelines for interacting with GitHub and request permissions from the user when commands fail due to restrictions in the agent environment.':
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agyPermissionedGithub',
          'Guidelines for interacting with GitHub and request permissions from the user when commands fail due to restrictions in the agent environment.'
        )
  },
  plugin: {
    "How to manage and create plugins — namespaced bundles of skills, agents, rules, MCP servers and hooks that install, enable and disable as a single unit. Use this skill when the user wants to enable, disable, install or uninstall a plugin, when they want to create a new plugin, or when a new customization should be packaged into a plugin rather than left loose. Also triggered by the /plugin slash command. Don't use for the underlying customization system itself — discovery roots, loading priority, or authoring a standalone skill, agent, rule, hook or MCP server outside a plugin; see the customizations guide skill for those.":
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agyPlugin',
          "How to manage and create plugins — namespaced bundles of skills, agents, rules, MCP servers and hooks that install, enable and disable as a single unit. Use this skill when the user wants to enable, disable, install or uninstall a plugin, when they want to create a new plugin, or when a new customization should be packaged into a plugin rather than left loose. Also triggered by the /plugin slash command. Don't use for the underlying customization system itself — discovery roots, loading priority, or authoring a standalone skill, agent, rule, hook or MCP server outside a plugin; see the customizations guide skill for those."
        )
  },
  'run-workflow': {
    "How to write and run a dynamic workflow script with the `run_workflow` tool: a Python script that orchestrates many agents with `agent`, `parallel`, `pipeline`, and `phase`. Use when a task splits into many independent or staged pieces of agent work (fan out over files, modules, bugs, or review angles, then aggregate), or when the user asks for a workflow. Don't use for a single delegated task (use a subagent) or for legacy workflow files (see migrate-workflows).":
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agyRunWorkflow',
          "How to write and run a dynamic workflow script with the `run_workflow` tool: a Python script that orchestrates many agents with `agent`, `parallel`, `pipeline`, and `phase`. Use when a task splits into many independent or staged pieces of agent work (fan out over files, modules, bugs, or review angles, then aggregate), or when the user asks for a workflow. Don't use for a single delegated task (use a subagent) or for legacy workflow files (see migrate-workflows)."
        )
  },
  swarm_monitor: {
    'ONLY for the native-swarm worker whose brief says it is the monitor. On a timer, it checks whether the whole swarm has stalled and calls on the one member who can unstick it. Coordinators and other workers: do not load this.':
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agySwarmMonitor',
          'ONLY for the native-swarm worker whose brief says it is the monitor. On a timer, it checks whether the whole swarm has stalled and calls on the one member who can unstick it. Coordinators and other workers: do not load this.'
        )
  },
  swarm_narrator: {
    "ONLY for the native-swarm worker whose brief says it is the narrator. It watches the board and keeps the facts behind the user's Overview (view.json) current. Coordinators and other workers: do not load this.":
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agySwarmNarrator',
          "ONLY for the native-swarm worker whose brief says it is the narrator. It watches the board and keeps the facts behind the user's Overview (view.json) current. Coordinators and other workers: do not load this."
        )
  },
  swarm_pane: {
    "ONLY for the coordinator of an active /swarm session. What the coordinator writes so the Swarm UI's Overview can show the swarm's goal, its groups of work and a screenshot timeline; load it before you brief and add the first workers. Outside /swarm, do not load this.":
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agySwarmPane',
          "ONLY for the coordinator of an active /swarm session. What the coordinator writes so the Swarm UI's Overview can show the swarm's goal, its groups of work and a screenshot timeline; load it before you brief and add the first workers. Outside /swarm, do not load this."
        )
  },
  theme: {
    "Create, customize, and package UI theme plugins (color palettes, syntax highlighting, and optional Home and Chat wallpapers). Use when the user types /theme or asks to create, make, customize, change, tune, or fix a UI theme, restyle how the app looks, pick custom colors, or add a Home or Chat wallpaper. Don't use for general plugin lifecycle (use plugin) or styling standalone web apps.":
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agyTheme',
          "Create, customize, and package UI theme plugins (color palettes, syntax highlighting, and optional Home and Chat wallpapers). Use when the user types /theme or asks to create, make, customize, change, tune, or fix a UI theme, restyle how the app looks, pick custom colors, or add a Home or Chat wallpaper. Don't use for general plugin lifecycle (use plugin) or styling standalone web apps."
        )
  },
  'ui-plugin-navigation': {
    "Discover UI plugin panels relevant to the current task and surface a one-click pill in chat to open (toggle) them in the side pane. Use when a running UI plugin's panel would help with what the user is doing, or right after the user enables a new UI plugin pane and a shortcut to open it is handy.":
      (t) =>
        t(
          'components.native-chat.builtinSkillDescriptions.agyUiPluginNavigation',
          "Discover UI plugin panels relevant to the current task and surface a one-click pill in chat to open (toggle) them in the side pane. Use when a running UI plugin's panel would help with what the user is doing, or right after the user enables a new UI plugin pane and a shortcut to open it is handy."
        )
  }
}
