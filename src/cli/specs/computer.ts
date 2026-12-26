import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { COMPUTER_BATCH_MAX_STEPS } from '../../shared/computer/computer-batch-types'
import {
  COMPUTER_WAIT_DEFAULT_TIMEOUT_MS,
  COMPUTER_WAIT_MAX_TIMEOUT_MS
} from '../../shared/computer/computer-wait-timeout'

const COMPUTER_FLAGS = [...GLOBAL_FLAGS, 'worktree', 'session', 'app']
const COMPUTER_WINDOW_TARGET_FLAGS = ['window-id', 'window-index']
const COMPUTER_OBSERVE_FLAGS = [
  ...COMPUTER_FLAGS,
  ...COMPUTER_WINDOW_TARGET_FLAGS,
  'restore-window',
  'no-screenshot',
  'screenshot-format',
  'screenshot-scale',
  'screenshot-max-edge'
]
const COMPUTER_ACTION_FLAGS = [...COMPUTER_OBSERVE_FLAGS, 'full-tree']

export const COMPUTER_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['computer', 'capabilities'],
    summary: 'Show computer-use provider capabilities',
    rootHelp: { section: 'Computer Use', order: -1 },
    usage: 'orca computer capabilities [--json]',
    allowedFlags: [...GLOBAL_FLAGS]
  },
  {
    path: ['computer', 'list-apps'],
    summary: 'List running apps available to computer-use',
    rootHelp: { section: 'Computer Use' },
    usage: 'orca computer list-apps [--json]',
    allowedFlags: [...GLOBAL_FLAGS]
  },
  {
    path: ['computer', 'permissions'],
    summary: 'Open computer-use permission setup',
    rootHelp: {
      section: 'Computer Use',
      order: -1,
      summary: 'Show or open computer-use permission setup'
    },
    usage: 'orca computer permissions [--id <accessibility|screenshots>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id']
  },
  {
    path: ['computer', 'launch-app'],
    summary: 'Start a closed app without taking the foreground',
    rootHelp: { section: 'Computer Use' },
    usage: 'orca computer launch-app <name|bundle|path> [--activate] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'app', 'activate'],
    positionalArgs: ['app'],
    notes: [
      'Leaves an app that is already running as it is. Use this instead of `open -a` or Start-Process, which bring the app to the front.',
      'Use --activate only when the user asked for the app to come forward: it takes the keyboard from whatever they are doing. It applies only when launch-app starts the app.',
      'macOS and Windows only.'
    ]
  },
  {
    path: ['computer', 'list-windows'],
    summary: 'List windows for an app available to computer-use',
    rootHelp: { section: 'Computer Use', summary: 'List visible windows for a target app' },
    usage: 'orca computer list-windows --app <name|bundle|pid:N> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'app']
  },
  {
    path: ['computer', 'get-app-state'],
    summary: 'Capture a compact accessibility snapshot of an app',
    rootHelp: { section: 'Computer Use' },
    usage:
      'orca computer get-app-state --app <name|bundle|pid:N> [--window-id <id> | --window-index <n>] [--worktree <selector> | --session <id>] [--element-index <n>] [--query <text>] [--max-elements <n>] [--restore-window] [--no-screenshot] [--screenshot-format <png|jpeg>] [--screenshot-scale <n>] [--screenshot-max-edge <px>] [--json]',
    allowedFlags: [...COMPUTER_OBSERVE_FLAGS, 'element-index', 'query', 'max-elements']
  },
  {
    path: ['computer', 'wait'],
    summary: 'Wait until an app shows text, enables a control, or opens a window',
    rootHelp: { section: 'Computer Use' },
    usage:
      'orca computer wait --app <name|bundle|pid:N> (--text <text> | --enabled <text> | --window-title <text>) [--timeout <ms>] [--window-id <id> | --window-index <n>] [--worktree <selector> | --session <id>] [--json]',
    allowedFlags: [
      ...COMPUTER_FLAGS,
      ...COMPUTER_WINDOW_TARGET_FLAGS,
      'text',
      'enabled',
      'window-title',
      'timeout'
    ],
    notes: [
      'Polls the accessibility tree (or, for --window-title, the window list) until the condition holds, then prints the matching elements or windows. Matching is a case-insensitive substring, like get-app-state --query.',
      '--enabled holds once an element contains the text and no element containing it is disabled.',
      `--timeout defaults to ${COMPUTER_WAIT_DEFAULT_TIMEOUT_MS} ms (at most ${COMPUTER_WAIT_MAX_TIMEOUT_MS}); on timeout the command fails with wait_timeout.`
    ]
  },
  {
    path: ['computer', 'click'],
    summary: 'Click an app element or window coordinate, optionally with modifiers',
    rootHelp: { section: 'Computer Use', summary: 'Click an app element or window coordinate' },
    usage:
      'orca computer click --app <app> (--element-index <n> | --x <x> --y <y>) [--window-id <id> | --window-index <n>] [--click-count <n>] [--mouse-button <left|right|middle>] [--modifiers <modifier-chord>] [--restore-window] [--no-screenshot] [--full-tree] [--json]',
    allowedFlags: [
      ...COMPUTER_ACTION_FLAGS,
      'element-index',
      'x',
      'y',
      'click-count',
      'mouse-button',
      'modifiers'
    ]
  },
  {
    path: ['computer', 'perform-secondary-action'],
    summary: 'Perform an advertised secondary accessibility action',
    rootHelp: { section: 'Computer Use', summary: 'Run an advertised accessibility action' },
    usage:
      'orca computer perform-secondary-action --app <app> --element-index <n> --action <name> [--window-id <id> | --window-index <n>] [--restore-window] [--no-screenshot] [--full-tree] [--json]',
    allowedFlags: [...COMPUTER_ACTION_FLAGS, 'element-index', 'action']
  },
  {
    path: ['computer', 'scroll'],
    summary: 'Scroll an app element or window coordinate',
    rootHelp: { section: 'Computer Use', summary: 'Scroll an app element' },
    usage:
      'orca computer scroll --app <app> (--element-index <n> | --x <x> --y <y>) --direction <up|down|left|right> [--window-id <id> | --window-index <n>] [--pages <n>] [--restore-window] [--no-screenshot] [--full-tree] [--json]',
    allowedFlags: [...COMPUTER_ACTION_FLAGS, 'element-index', 'x', 'y', 'direction', 'pages']
  },
  {
    path: ['computer', 'drag'],
    summary: 'Drag between app elements or window coordinates',
    rootHelp: { section: 'Computer Use' },
    usage:
      'orca computer drag --app <app> (--from-element-index <n> --to-element-index <n> | --from-x <x> --from-y <y> --to-x <x> --to-y <y>) [--window-id <id> | --window-index <n>] [--restore-window] [--no-screenshot] [--full-tree] [--json]',
    allowedFlags: [
      ...COMPUTER_ACTION_FLAGS,
      'from-element-index',
      'to-element-index',
      'from-x',
      'from-y',
      'to-x',
      'to-y'
    ]
  },
  {
    path: ['computer', 'type-text'],
    summary: 'Type literal text at the current app focus or into an element',
    rootHelp: { section: 'Computer Use' },
    usage:
      'orca computer type-text --app <app> (--text <text> | --text-stdin) [--element-index <n>] [--window-id <id> | --window-index <n>] [--restore-window] [--no-screenshot] [--full-tree] [--json]',
    allowedFlags: [...COMPUTER_ACTION_FLAGS, 'element-index', 'text', 'text-stdin']
  },
  {
    path: ['computer', 'press-key'],
    summary: 'Press a single key such as Return or Escape',
    rootHelp: { section: 'Computer Use' },
    usage:
      'orca computer press-key --app <app> --key <key> [--window-id <id> | --window-index <n>] [--allow-system-shortcut] [--restore-window] [--no-screenshot] [--full-tree] [--json]',
    allowedFlags: [...COMPUTER_ACTION_FLAGS, 'key', 'allow-system-shortcut']
  },
  {
    path: ['computer', 'hotkey'],
    summary: 'Press a platform-aware key combination',
    rootHelp: {
      section: 'Computer Use',
      summary: 'Press a shortcut combination such as CmdOrCtrl+A'
    },
    usage:
      'orca computer hotkey --app <app> --key <key-combo> [--window-id <id> | --window-index <n>] [--allow-system-shortcut] [--restore-window] [--no-screenshot] [--full-tree] [--json]',
    allowedFlags: [...COMPUTER_ACTION_FLAGS, 'key', 'allow-system-shortcut']
  },
  {
    path: ['computer', 'paste-text'],
    summary: 'Paste exact text at the current app focus',
    rootHelp: { section: 'Computer Use', summary: 'Paste text through the native clipboard path' },
    usage:
      'orca computer paste-text --app <app> (--text <text> | --text-stdin) [--window-id <id> | --window-index <n>] [--restore-window] [--no-screenshot] [--full-tree] [--json]',
    allowedFlags: [...COMPUTER_ACTION_FLAGS, 'text', 'text-stdin']
  },
  {
    path: ['computer', 'set-value'],
    summary: 'Set the value of a settable app element',
    rootHelp: { section: 'Computer Use' },
    usage:
      'orca computer set-value --app <app> --element-index <n> (--value <text> | --value-stdin) [--window-id <id> | --window-index <n>] [--restore-window] [--no-screenshot] [--full-tree] [--json]',
    allowedFlags: [...COMPUTER_ACTION_FLAGS, 'element-index', 'value', 'value-stdin']
  },
  {
    path: ['computer', 'run'],
    summary: 'Run several computer-use steps in one request and return the new app state',
    usage:
      "orca computer run (--steps '<json>' | --steps - | --steps-file <path>) [--app <app>] [--window-id <id>] [--tree <diff|full|none>] [--image <jpeg|png>] [--screenshot-max-edge <px>] [--settle-max-ms <ms>] [--say <text>] [--worktree <selector> | --session <id>] [--json]",
    allowedFlags: [
      ...COMPUTER_FLAGS,
      'window-id',
      'steps',
      'steps-file',
      'tree',
      'image',
      'screenshot-max-edge',
      'settle-max-ms',
      'say'
    ],
    notes: [
      'Experimental and macOS only; the user turns it on in Settings > Experimental > Fast computer use.',
      `Steps are a JSON array of up to ${COMPUTER_BATCH_MAX_STEPS}: {"do":"click","at":{"index":12}}, {"do":"type","text":"milk"}, {"do":"key","combo":"Return"}, also paste, set, scroll, drag, secondary, wait, launch and observe. "at" is {"index":n} from the last state or {"x":n,"y":n} in the window.`,
      'Steps run in order in the background and stop at the first failure; the exit code is 1 when a step failed or the batch was stopped.',
      'The result carries the app state after the steps (a tree diff, no screenshot, unless --tree or --image say otherwise), so there is no need to observe again.',
      'Ctrl-C or `orca computer cancel` stops a running batch before its next step.'
    ],
    examples: [
      'orca computer run --app Notes --steps \'[{"do":"click","at":{"index":14}},{"do":"type","text":"Groceries"},{"do":"key","combo":"Return"}]\''
    ]
  },
  {
    path: ['computer', 'cancel'],
    summary: 'Stop the computer-use batch that is running',
    usage: 'orca computer cancel [--run <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'run'],
    notes: [
      'Without --run it stops whichever batch is running. Steps already delivered are not undone.'
    ]
  },
  {
    path: ['computer', 'mcp'],
    summary: 'Serve computer use to an agent as an MCP server on stdio',
    usage: 'orca computer mcp [--session <id>]',
    allowedFlags: [...GLOBAL_FLAGS, 'session'],
    notes: [
      'Tools: computer_observe and computer_batch. One process serves the whole agent session, so actions do not pay for a CLI start each.',
      'Add it to an agent as a stdio MCP server with the command `orca` and the arguments `computer mcp`.',
      'Experimental and macOS only; the user turns it on in Settings > Experimental > Fast computer use.'
    ]
  }
]
