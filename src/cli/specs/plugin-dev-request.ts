import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

/** `orca plugin dev hook`. */
const PLUGIN_DEV_HOOK_COMMAND_SPEC: CommandSpec = {
  path: ['plugin', 'dev', 'hook'],
  summary: "Run a hook through a development plugin's worker and print what the chain decided",
  rootHelp: { section: 'Plugins', order: 3, summary: "Run a hook through a dev plugin's worker" },
  usage: 'orca plugin dev hook <dir|plugin-key> <hook> --data <json> [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'target', 'event', 'data'],
  positionalArgs: ['target', 'event'],
  notes: [
    "Runs the worker's `orca.hooks.on` handlers with that plugin as the only one in the chain, under the same deadline and checks as a real hook; nothing in Orca acts on the result. The plugin must be an approved development plugin listing the hook in contributes.hooks.",
    "--data is the hook's event as JSON (the host API reference lists them). Prints `{ pluginKey, event, decision }`, where decision is `{ kind: 'continue', event }` or `{ kind: 'deny', reason }`. A timeout or throw counts as passing and shows in `orca plugin logs`."
  ],
  examples: [
    'orca plugin dev hook . terminal.send --data \'{"terminalId":"t1","text":"rm -rf /","enter":true,"inputKind":"driving"}\''
  ]
}

/** `orca plugin dev request`. */
const PLUGIN_DEV_REQUEST_COMMAND_SPEC: CommandSpec = {
  path: ['plugin', 'dev', 'request'],
  summary: "Call a development plugin's worker handler the way a panel's plugin.request does",
  rootHelp: {
    section: 'Plugins',
    order: 3,
    summary: "Call a dev plugin's worker handler like a panel"
  },
  usage:
    'orca plugin dev request <dir|plugin-key> <name> [--data <json>] [--panel <id>] [--timeout-ms <ms>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'target', 'name', 'data', 'panel', 'timeout-ms'],
  positionalArgs: ['target', 'name'],
  notes: [
    "Runs the handler the worker registered with `orca.panels.handle(name, …)` through the same bridge an open panel's `plugin.request` uses: the plugin must be an approved development plugin with `main`, and its worker starts if it is not running.",
    '--data is the input as JSON; without it the handler gets null, as `plugin.request(name)` sends. --panel sets the caller panel id the handler sees (default `orca-cli`); --timeout-ms is how long the handler may take (default 30000, at most 120000).',
    "Prints `{ pluginKey, name, result }`. A handler error fails with `plugin_request_failed` and the worker's code in `requestCode` (`unknown_method` when nothing handles the name, `timeout`, `unavailable`, or the code the handler threw).",
    'Installed plugins are refused; load the folder with `orca plugin dev load` first, or use `orca plugin request` for a handler an installed plugin grants the CLI.'
  ],
  examples: [
    'orca plugin dev request . count --data \'{"by":1}\'',
    'orca plugin dev request acme.notes notes.list --json'
  ]
}

/** `orca plugin request`. */
const PLUGIN_REQUEST_COMMAND_SPEC: CommandSpec = {
  path: ['plugin', 'request'],
  summary: 'Call a handler an installed plugin exposes to the CLI',
  rootHelp: { section: 'Plugins', order: 2 },
  usage:
    'orca plugin request <plugin-key> <name> [--data <json>] [--timeout-ms <ms>] [--environment <id>] [--json]',
  allowedFlags: [...GLOBAL_FLAGS, 'plugin', 'name', 'data', 'timeout-ms'],
  positionalArgs: ['plugin', 'name'],
  notes: [
    'Runs the handler the worker registered with `orca.panels.handle(name, …)`, on the host --environment selects. The plugin must be installed, enabled and approved there, and its manifest must grant this exact handler with `{"kind":"cli:request","handler":"<name>"}`.',
    '--data is the input as JSON (at most 64 KiB); without it the handler gets null. The handler sees the caller panel id `orca-cli`. --timeout-ms is how long it may take (default 30000, at most 120000).',
    "Prints the handler's result; with --json, `{ ok: true, result: { pluginKey, name, result } }`. A handler error fails with `plugin_request_failed` and the worker's code in `requestCode`.",
    "When --timeout-ms passes, the host answers `timeout`, cancels the request and aborts the handler's `signal`; a handler that ignores it may keep running, and a killed CLI may not cancel it, so treat the outcome as unknown.",
    'For a development folder, use `orca plugin dev request`.'
  ],
  examples: [
    'orca plugin request acme.player player.pause --json',
    'orca plugin request acme.notes notes.list --data \'{"limit":5}\' --environment studio-mac --json'
  ]
}

/** Commands that call a plugin's worker directly; listed in PLUGIN_RUNTIME_COMMAND_SPECS. */
export const PLUGIN_WORKER_CALL_SPECS: CommandSpec[] = [
  PLUGIN_DEV_HOOK_COMMAND_SPEC,
  PLUGIN_DEV_REQUEST_COMMAND_SPEC,
  PLUGIN_REQUEST_COMMAND_SPEC
]
