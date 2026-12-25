import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { EXIT_CODES_NOTE } from './plugin'
import { PLUGIN_SETTINGS_COMMAND_SPECS } from './plugin-settings'
import { PLUGIN_DEV_HOOK_COMMAND_SPEC, PLUGIN_DEV_REQUEST_COMMAND_SPEC } from './plugin-dev-request'

const APPROVE_NOTE =
  'Content-only plugins (themes, icons, syntaxes, translations) need no approval. Anything that runs code or acts in Orca fails with approval_required, which lists exactly what it would be granted, why, and the command to re-run with --approve <fingerprint>. The fingerprint is bound to that plugin, version, files and access; anything different needs a new one.'

export const PLUGIN_RUNTIME_COMMAND_SPECS: CommandSpec[] = [
  ...PLUGIN_SETTINGS_COMMAND_SPECS,
  {
    path: ['plugin', 'list'],
    summary: 'List plugins on the Orca host with their status and access level',
    rootHelp: { section: 'Plugins', summary: 'List plugins on the Orca host' },
    usage: 'orca plugin list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Status is running, idle, pending (waiting for approval), disabled, errored or invalid; dev marks development folders.'
    ],
    examples: ['orca plugin list --json']
  },
  {
    path: ['plugin', 'logs'],
    summary: 'Print the recent log lines of a plugin',
    rootHelp: { section: 'Plugins', summary: "Print a plugin's recent log lines" },
    usage: 'orca plugin logs <plugin-key> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'plugin'],
    positionalArgs: ['plugin'],
    notes: ['Shows the last lines a plugin worker printed and its activation errors.'],
    examples: ['orca plugin logs acme.notes --json']
  },
  {
    path: ['plugin', 'enable'],
    summary: 'Enable a plugin; code and capabilities need --approve',
    rootHelp: { section: 'Plugins', order: 1, summary: 'Enable a plugin (code needs --approve)' },
    usage: 'orca plugin enable <plugin-key> [--approve <fingerprint>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'plugin', 'approve'],
    positionalArgs: ['plugin'],
    notes: [
      APPROVE_NOTE,
      'Enabling a plugin that is already approved and running needs nothing; re-enabling a disabled plugin that runs code needs --approve again.',
      EXIT_CODES_NOTE
    ],
    examples: ['orca plugin enable acme.dusk', 'orca plugin enable acme.notes --approve ap1-…']
  },
  {
    path: ['plugin', 'disable'],
    summary: 'Disable a plugin',
    rootHelp: { section: 'Plugins', order: 1 },
    usage: 'orca plugin disable <plugin-key> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'plugin'],
    positionalArgs: ['plugin'],
    notes: [
      'Never needs approval. Pauses the automations the plugin created; enabling it again does not resume them.'
    ],
    examples: ['orca plugin disable acme.notes']
  },
  {
    path: ['plugin', 'system', 'on'],
    summary: 'Turn plugins on for the Orca host',
    usage: 'orca plugin system on [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'The same switch as "Turn on plugins" in Settings → Plugins, for a host with no window such as `orca serve`.',
      'Approves nothing: only plugins approved earlier start; anything else still needs its own --approve.'
    ],
    examples: ['orca plugin system on', 'orca plugin system on --environment build-box --json']
  },
  {
    path: ['plugin', 'system', 'off'],
    summary: 'Turn plugins off for the Orca host',
    usage: 'orca plugin system off [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Stops every plugin and keeps installs, approvals and development folders. Never needs approval.',
      'Pauses the automations plugins created; they stay paused when plugins are turned back on.'
    ],
    examples: ['orca plugin system off']
  },
  {
    path: ['plugin', 'restart'],
    summary: "Stop a plugin's worker so its next command or event starts it fresh",
    rootHelp: { section: 'Plugins', order: 2, summary: "Restart a plugin's worker" },
    usage: 'orca plugin restart <plugin-key> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'plugin'],
    positionalArgs: ['plugin'],
    notes: [
      'Never needs approval and keeps the plugin enabled. Also clears a worker stopped for crashing repeatedly.',
      'Dev folders restart their worker on file changes already; use this to rerun startup code.',
      EXIT_CODES_NOTE
    ],
    examples: ['orca plugin restart acme.notes']
  },
  {
    path: ['plugin', 'dev', 'watch'],
    summary: 'Load a plugin folder, then stream its logs and reloads until Ctrl-C',
    rootHelp: {
      section: 'Plugins',
      order: 3,
      summary: 'Load a folder, stream its logs and reloads'
    },
    usage:
      'orca plugin dev watch <dir> [--check] [--shot <out-dir> [--shot-panel <id>]] [--approve <fingerprint>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dir', 'approve', 'check', 'shot', 'shot-panel'],
    positionalArgs: ['dir'],
    notes: [
      'The inner loop: loads the folder like `orca plugin dev load` (refreshing its .orca/types), then prints each log line its panels, editors and worker write, every reload a save causes, and status changes such as errored or invalid with the error.',
      'A first load that needs approval, run in a terminal without --json, shows the grants and asks `Approve and load? [y/N]`; yes loads it with that fingerprint and keeps watching. Anything else, --json or no terminal (agents, pipes) fails like `orca plugin dev load` (exit 3, with the re-run command).',
      'When an edit asks for new access it prints the `orca plugin dev reload <dir> --approve <fingerprint>` command to run from another shell; this one keeps watching.',
      'Ctrl-C unloads the folder (unless it was loaded before this command) and exits 0; a second Ctrl-C exits at once. If the connection to Orca drops it says so and exits 1.',
      "--check runs `orca plugin check` after the load and after each reload and prints the result inline (one `check` event with --json; it fails while Orca does not run the plugin, such as pending approval, even if the panels render). Like `orca plugin check` it runs the plugin's code on this machine, unsandboxed, so use it on code you trust; it needs a local folder.",
      '--shot <out-dir> opens one panel in the right sidebar once (the first, or --shot-panel <id>; an unknown id fails at start), then after the load and each reload that leaves the plugin running saves a PNG of it, like `orca plugin shot`, to <out-dir>/<plugin-key>-<panel>.png (overwritten; a `shot` event). It never switches the sidebar again: while you show another tab or close the sidebar it skips, with one `shot_skipped` event per time away, and resumes when the panel is back. With --check, the check runs first. Needs the Orca desktop app.',
      '--json prints one JSON object per line: `loaded`, `log`, `reloaded`, `status`, `approval`, `check`, `shot`, `shot_skipped`, `warning`, `disconnected`, `unloaded` (field `type`). A failed first load prints the usual error envelope instead, on one line.',
      APPROVE_NOTE,
      'With --environment the folder is a path on that Orca server; pass it absolute.',
      EXIT_CODES_NOTE
    ],
    examples: [
      'orca plugin dev watch .',
      'orca plugin dev watch ./todo-panel --check',
      'orca plugin dev watch ./todo-panel --check --shot ./.orca/shots',
      'orca plugin dev watch ./notes-editor --json'
    ]
  },
  {
    path: ['plugin', 'dev', 'load'],
    summary: 'Load a plugin folder into Orca as a development plugin',
    rootHelp: { section: 'Plugins', order: 3, summary: 'Load a plugin folder for development' },
    usage: 'orca plugin dev load <dir> [--approve <fingerprint>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dir', 'approve'],
    positionalArgs: ['dir'],
    notes: [
      'Adds the folder to Settings → Plugins → Development folders on the Orca host; it overrides an installed plugin with the same key.',
      'Orca reloads the plugin when its files change. For an approved panel, editor or worker, later code edits run without asking again; new access does not.',
      '.ts, .tsx, .mts and .jsx files load without a build step. When the folder uses them (or components panels) and is on this machine, this also refreshes its .orca/types typings, like `orca plugin types`.',
      APPROVE_NOTE,
      'Without approval the folder stays loaded but nothing in it runs.',
      'With --environment the folder is a path on that Orca server; pass it absolute.',
      EXIT_CODES_NOTE
    ],
    examples: ['orca plugin dev load ./dusk-theme', 'orca plugin dev load ./notes-editor --json']
  },
  {
    path: ['plugin', 'dev', 'reload'],
    summary: 'Reload development plugins now, or one folder and re-check its approval',
    rootHelp: { section: 'Plugins', order: 3, summary: 'Reload development plugins' },
    usage: 'orca plugin dev reload [<dir>] [--approve <fingerprint>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dir', 'approve'],
    positionalArgs: ['dir'],
    notes: [
      'Orca already reloads on file changes; use this when a change was missed (network or WSL folders) or after changing commands or shortcuts, which need a new approval.',
      EXIT_CODES_NOTE
    ],
    examples: ['orca plugin dev reload', 'orca plugin dev reload ./notes-editor --json']
  },
  {
    path: ['plugin', 'dev', 'inspect'],
    summary: "Open DevTools for a plugin's open panels and editors",
    rootHelp: { section: 'Plugins', order: 3, summary: "Open DevTools for a plugin's open frames" },
    usage: 'orca plugin dev inspect <plugin-key> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'plugin'],
    positionalArgs: ['plugin'],
    notes: [
      'Desktop app only: opens one detached DevTools window per open frame. Console errors and uncaught exceptions also reach `orca plugin logs` without it.',
      EXIT_CODES_NOTE
    ],
    examples: ['orca plugin dev inspect acme.notes']
  },
  {
    path: ['plugin', 'dev', 'emit'],
    summary: "Fire a test event at a development plugin's worker and open panels",
    rootHelp: {
      section: 'Plugins',
      order: 3,
      summary: "Fire a test event at a dev plugin's worker"
    },
    usage: 'orca plugin dev emit <dir|plugin-key> <event> [--data <json>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'target', 'event', 'data'],
    positionalArgs: ['target', 'event'],
    notes: [
      "Runs the worker's `orca.events.on` handlers and the plugin's open panels' `orca.on` handlers without the real trigger, under the normal rules: the plugin must be an approved development plugin granted the event's capability. The worker hears it when it lists the event in contributes.events (it starts if it is not running); an open panel hears it once it has subscribed. It is refused when nothing listens.",
      "--data is the payload as JSON, checked against the event's schema (the host API reference lists them). An unknown event is refused with the list of events.",
      'Prints `{ pluginKey, event, delivered: { worker, panels } }`: whether the worker got it and how many open panels did. Handler errors go to `orca plugin logs` and `orca plugin dev watch`.',
      'Installed plugins are refused; load the folder with `orca plugin dev load` first.'
    ],
    examples: [
      'orca plugin dev emit . workspace.created --data \'{"workspaceId":"wt-1","kind":"worktree","path":"/repo","branch":"main"}\'',
      'orca plugin dev emit acme.notes agent.status.changed --data \'{"workspaceId":null,"paneKey":"p1","state":"done","receivedAt":1}\' --json'
    ]
  },
  PLUGIN_DEV_HOOK_COMMAND_SPEC,
  PLUGIN_DEV_REQUEST_COMMAND_SPEC,
  {
    path: ['plugin', 'dev', 'unload'],
    summary: 'Remove a development folder from Orca',
    rootHelp: { section: 'Plugins', order: 3, summary: 'Remove a development folder' },
    usage: 'orca plugin dev unload <dir|plugin-key> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'target'],
    positionalArgs: ['target'],
    notes: [
      'Never needs approval. An installed plugin with the same key comes back, needing its own approval if access differs.'
    ],
    examples: ['orca plugin dev unload ./notes-editor', 'orca plugin dev unload acme.notes']
  }
]
