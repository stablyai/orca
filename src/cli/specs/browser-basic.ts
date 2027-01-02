import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '#shared/cli/cli-argument-boundary'
import { TOOL_OUTPUT_MAX_CHARS } from '#shared/tool-output-limits'
import { withBrowserPageTarget } from './browser-page-target'
import { BROWSER_IDENTITY_SPECS } from './browser-identity'
import { BROWSER_WAIT_DEFAULT_TIMEOUT_MS } from '#shared/browser/automation/browser-wait-timeout'

export const BROWSER_BASIC_COMMAND_SPECS: CommandSpec[] = withBrowserPageTarget([
  ...BROWSER_IDENTITY_SPECS,
  {
    path: ['open-url'],
    summary: 'Open a URL on the paired client that hosts this terminal',
    usage: 'orca open-url --url <url> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'url', 'worktree'],
    notes: ['`orca <http(s) url>` is shorthand, so headless terminals can use orca as BROWSER.']
  },
  {
    path: ['browser', 'snapshot'],
    retiredPaths: [['snapshot']],
    summary: 'Capture an accessibility snapshot of the active browser tab',
    usage:
      'orca browser snapshot [--interactive] [--compact] [--depth <n>] [--selector <css>] [--urls] [--delta | --full] [--worktree <selector>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'interactive',
      'compact',
      'depth',
      'selector',
      'urls',
      'delta',
      'full',
      'worktree'
    ],
    notes: [
      'Without flags the snapshot is the whole accessibility tree, including page text.',
      'Each page keeps one --delta baseline: a navigation, a large change or different flags return the whole tree again and replace it.'
    ]
  },
  {
    path: ['browser', 'screenshot'],
    retiredPaths: [['screenshot']],
    summary: 'Save a viewport screenshot of the active browser tab and print its path',
    usage:
      'orca browser screenshot [--format <png|jpeg>] [--if-changed] [--annotate] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'format', 'if-changed', 'annotate', 'worktree'],
    notes: [
      "In Orca's desktop browser the image is in CSS pixels, so its x/y match page coordinates for `orca browser mouse`."
    ]
  },
  {
    path: ['browser', 'click'],
    retiredPaths: [['click']],
    summary: 'Click a browser element by ref or CSS/XPath selector',
    usage:
      'orca browser click (--element <ref|selector> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree'],
    notes: [
      'Dispatches a trusted browser click, including when targeting an element with --selector.'
    ]
  },
  {
    path: ['browser', 'fill'],
    retiredPaths: [['fill']],
    summary: 'Clear and fill a browser input by ref or CSS/XPath selector',
    usage:
      'orca browser fill (--element <ref|selector> | --selector <css|xpath>) (--value <text> | --value-stdin) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'value', 'value-stdin', 'worktree'],
    notes: ['--value-stdin drops one trailing newline and rejects empty input.']
  },
  {
    path: ['browser', 'type'],
    retiredPaths: [['type']],
    summary: 'Type text at the current browser focus',
    usage: 'orca browser type --input <text> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'input', 'worktree']
  },
  {
    path: ['browser', 'select'],
    retiredPaths: [['select']],
    summary: 'Select a dropdown option by ref or CSS/XPath selector',
    usage:
      'orca browser select (--element <ref|selector> | --selector <css|xpath>) --value <value> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'value', 'worktree']
  },
  {
    path: ['browser', 'scroll'],
    retiredPaths: [['scroll']],
    summary: 'Scroll the browser viewport',
    usage:
      'orca browser scroll --direction <up|down> [--amount <pixels>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'direction', 'amount', 'worktree']
  },
  {
    path: ['browser', 'goto'],
    retiredPaths: [['goto']],
    summary: 'Navigate the active browser tab to a URL',
    usage: 'orca browser goto --url <url> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'url', 'worktree']
  },
  {
    path: ['browser', 'back'],
    retiredPaths: [['back']],
    summary: 'Navigate back in browser history',
    usage: 'orca browser back [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'reload'],
    retiredPaths: [['reload']],
    summary: 'Reload the active browser tab',
    usage: 'orca browser reload [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'eval'],
    retiredPaths: [['eval']],
    summary: 'Evaluate JavaScript in the browser page context',
    usage: 'orca browser eval --expression <js> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'expression', 'worktree'],
    notes: [
      `On desktop, --json keeps result.result as text and adds result.value for serializable values up to ${TOOL_OUTPUT_MAX_CHARS} characters.`,
      'When value is absent, parse result.result only when result.resultEncoding is "json". Older desktops and non-JSON values such as undefined have no encoding.',
      'Headless servers return native values such as false and 42 in result.result.'
    ]
  },
  {
    path: ['browser', 'wait'],
    retiredPaths: [['wait']],
    summary: 'Wait for element, text, URL, load state, JS condition, or timeout',
    usage:
      'orca browser wait [--selector <sel>] [--timeout <ms>] [--text <text>] [--url <pattern>] [--load <state>] [--fn <js>] [--state <hidden|visible>] [--worktree <selector>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'selector',
      'timeout',
      'text',
      'url',
      'load',
      'fn',
      'state',
      'worktree'
    ],
    notes: [
      `With a condition, --timeout is how long to wait for it (default ${BROWSER_WAIT_DEFAULT_TIMEOUT_MS} ms). Without one, --timeout is a plain pause.`
    ]
  },
  {
    path: ['browser', 'check'],
    retiredPaths: [['check']],
    summary: 'Check a checkbox/radio by ref or CSS/XPath selector',
    usage:
      'orca browser check (--element <ref|selector> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree']
  },
  {
    path: ['browser', 'uncheck'],
    retiredPaths: [['uncheck']],
    summary: 'Uncheck a checkbox/radio by ref or CSS/XPath selector',
    usage:
      'orca browser uncheck (--element <ref|selector> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree']
  },
  {
    path: ['browser', 'focus'],
    retiredPaths: [['focus']],
    summary: 'Focus a browser element by ref or CSS/XPath selector',
    usage:
      'orca browser focus (--element <ref|selector> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree']
  },
  {
    path: ['browser', 'clear'],
    retiredPaths: [['clear']],
    summary: 'Clear an input element by ref or CSS/XPath selector',
    usage:
      'orca browser clear (--element <ref|selector> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree']
  },
  {
    path: ['browser', 'select-all'],
    retiredPaths: [['select-all']],
    summary: 'Select all text in an input by ref or CSS/XPath selector',
    usage:
      'orca browser select-all (--element <ref|selector> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree']
  },
  {
    path: ['browser', 'keypress'],
    retiredPaths: [['keypress']],
    summary: 'Press a key (Enter, Tab, Escape, ArrowDown, etc.)',
    usage: 'orca browser keypress --key <name> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'worktree']
  },
  {
    path: ['browser', 'pdf'],
    retiredPaths: [['pdf']],
    summary: 'Save the active browser tab as a PDF and print its path',
    usage: 'orca browser pdf [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'full-screenshot'],
    retiredPaths: [['full-screenshot']],
    summary: 'Save a full-page screenshot (beyond viewport) and print its path',
    usage: 'orca browser full-screenshot [--format <png|jpeg>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'format', 'worktree']
  },
  {
    path: ['browser', 'hover'],
    retiredPaths: [['hover']],
    summary: 'Hover over a browser element by ref or CSS/XPath selector',
    usage:
      'orca browser hover (--element <ref|selector> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree']
  },
  {
    path: ['browser', 'drag'],
    retiredPaths: [['drag']],
    summary: 'Drag from one element to another',
    usage:
      'orca browser drag --from <ref|selector> --to <ref|selector> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'from', 'to', 'worktree']
  },
  {
    path: ['browser', 'upload'],
    retiredPaths: [['upload']],
    summary: 'Upload files to a file input, or to the one a picker button opens',
    usage:
      'orca browser upload (--element <ref|selector> | --selector <css|xpath>) --files <path,...> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'files', 'worktree']
  },
  {
    path: ['browser', 'tab', 'list'],
    retiredPaths: [['tab', 'list']],
    summary: 'List open browser tabs',
    usage: 'orca browser tab list [--worktree <selector|all>] [--show-profile] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'show-profile'],
    notes: [
      'Without --worktree, lists the current worktree, or every worktree when none resolves. Pass --worktree all to list every worktree.'
    ]
  },
  {
    path: ['browser', 'tab', 'show'],
    retiredPaths: [['tab', 'show']],
    summary: 'Show one browser tab by page id',
    usage: 'orca browser tab show --page <id> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'tab', 'annotations'],
    retiredPaths: [['tab', 'annotations']],
    summary: "Show the notes the user left on a browser tab and hasn't sent yet",
    usage: 'orca browser tab annotations [--page <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'tab', 'current'],
    retiredPaths: [['tab', 'current']],
    summary: 'Show the current browser tab',
    usage: 'orca browser tab current [--worktree <selector|all>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'tab', 'switch'],
    retiredPaths: [['tab', 'switch']],
    summary: 'Switch the active browser tab',
    usage:
      'orca browser tab switch (--index <n> | --page <id>) [--worktree <selector>] [--focus] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'index', 'worktree', 'focus']
  },
  {
    path: ['browser', 'tab', 'create'],
    retiredPaths: [['tab', 'create']],
    summary: 'Create a new browser tab in the current worktree',
    usage:
      'orca browser tab create [--url <url>] [--worktree <selector>] [--profile <id>] [--split <right|left|down|up>] [--headless] [--on-this-device] [--color <name|#rrggbb|none>] [--pinned] [--focus] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'url',
      'worktree',
      'profile',
      'split',
      'headless',
      'on-this-device',
      'color',
      'pinned',
      'focus'
    ],
    booleanFlags: ['headless', 'on-this-device', 'pinned'],
    notes: [
      "The tab opens behind the visible one; --focus shows it in its worktree without switching worktrees. On a Linux server, WSL or SSH host, the tab opens on the Orca desktop that shows that host's tabs, and the command fails when none can. --headless opens it in the host's own headless browser instead, which no desktop or phone shows. --color accepts a named tab bar color (blue, purple, pink, red, orange, yellow, green, teal, gray) or a #rgb/#rrggbb hex color; --pinned pins the workspace tab.",
      "--on-this-device opens the tab in the Orca desktop on the computer that runs the command, also in a workspace on its WSL host or a paired computer. The page then uses this computer's network: `localhost` is this computer, not the workspace's host. Name such a workspace by its id, `identity:` id or `path:`; without --worktree the tab opens in the workspace the command runs in. A script or plugin that runs neither in a workspace's folder nor in an Orca terminal must pass --worktree; the floating terminal uses the workspace on screen. A WSL shell cannot use it. It never starts a WSL host."
    ]
  },
  {
    path: ['browser', 'tab', 'set'],
    summary: 'Set the color or pin state of a browser tab',
    usage:
      'orca browser tab set --page <id> [--color <name|#rrggbb|none>] [--pinned <true|false>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'color', 'pinned', 'worktree'],
    notes: [
      'At least one of --color or --pinned is required. --color accepts a named tab bar color or a #rgb/#rrggbb hex color; none clears it.'
    ]
  },
  {
    path: ['browser', 'tab', 'close'],
    retiredPaths: [['tab', 'close']],
    destructive: true,
    summary: 'Close a browser tab',
    usage: 'orca browser tab close [--index <n> | --page <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'index', 'worktree']
  },
  {
    path: ['browser', 'exec'],
    retiredPaths: [['exec']],
    summary: 'Run any agent-browser command against the active browser tab',
    usage: 'orca browser exec --command "<agent-browser command>" [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'command', 'worktree'],
    notes: [
      'Inside double quotes, \\" is a literal quote. Put a value ending in a backslash in single quotes (for example, \'C:\\my files\\\'), double a trailing backslash before a closing double quote on desktop (\\\\"), or use a typed command such as orca browser fill.'
    ]
  }
])
