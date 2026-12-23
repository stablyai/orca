import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { withBrowserPageTarget } from './browser-page-target'
import { BROWSER_EXTENSION_SPECS } from './browser-extension'
import { BROWSER_COOKIE_IMPORT_SPECS } from './browser-cookie-import'

export const BROWSER_ADVANCED_COMMAND_SPECS: CommandSpec[] = withBrowserPageTarget([
  ...BROWSER_EXTENSION_SPECS,
  {
    path: ['browser', 'cookie', 'get'],
    retiredPaths: [['cookie', 'get']],
    summary: 'Get cookies for the active tab (optionally filter by URL)',
    usage: 'orca browser cookie get [--url <url>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'url', 'worktree']
  },
  {
    path: ['browser', 'cookie', 'set'],
    retiredPaths: [['cookie', 'set']],
    summary: 'Set a cookie',
    usage:
      'orca browser cookie set --name <n> --value <v> [--domain <d>] [--path <p>] [--secure] [--httpOnly] [--sameSite <s>] [--expires <epoch>] [--worktree <selector>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'name',
      'value',
      'domain',
      'path',
      'secure',
      'httpOnly',
      'sameSite',
      'expires',
      'worktree'
    ],
    booleanFlags: ['secure', 'httpOnly']
  },
  {
    path: ['browser', 'cookie', 'delete'],
    retiredPaths: [['cookie', 'delete']],
    destructive: true,
    summary: 'Delete a cookie by name',
    usage:
      'orca browser cookie delete --name <n> [--domain <d>] [--url <u>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'domain', 'url', 'worktree']
  },
  ...BROWSER_COOKIE_IMPORT_SPECS,
  {
    path: ['browser', 'viewport'],
    retiredPaths: [['viewport']],
    summary: 'Set browser viewport size; it holds across loads and pane resizes until --reset',
    usage:
      'orca browser viewport (--width <w> --height <h> [--scale <n>] [--mobile] | --reset) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'width', 'height', 'scale', 'mobile', 'reset', 'worktree'],
    booleanFlags: ['reset']
  },
  {
    path: ['browser', 'geolocation'],
    retiredPaths: [['geolocation']],
    summary: 'Override browser geolocation',
    usage:
      'orca browser geolocation --latitude <lat> --longitude <lon> [--accuracy <n>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'latitude', 'longitude', 'accuracy', 'worktree']
  },
  {
    path: ['browser', 'intercept', 'enable'],
    retiredPaths: [['intercept', 'enable']],
    summary: 'Enable request interception (pause matching requests)',
    usage: 'orca browser intercept enable [--patterns <glob,...>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'patterns', 'worktree']
  },
  {
    path: ['browser', 'intercept', 'disable'],
    retiredPaths: [['intercept', 'disable']],
    summary: 'Disable request interception',
    usage: 'orca browser intercept disable [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'intercept', 'list'],
    retiredPaths: [['intercept', 'list']],
    summary: 'List paused (intercepted) requests',
    usage: 'orca browser intercept list [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'capture', 'start'],
    retiredPaths: [['capture', 'start']],
    summary: 'Start capturing console and network events',
    usage: 'orca browser capture start [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'capture', 'stop'],
    retiredPaths: [['capture', 'stop']],
    summary: 'Stop capturing console and network events',
    usage: 'orca browser capture stop [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'console'],
    retiredPaths: [['console']],
    summary: 'Show captured console log entries',
    usage: 'orca browser console [--limit <n>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'limit', 'worktree']
  },
  {
    path: ['browser', 'network'],
    retiredPaths: [['network']],
    summary: 'Show captured network requests',
    usage:
      'orca browser network [--limit <n>] [--request-headers] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'limit', 'request-headers', 'worktree'],
    booleanFlags: ['request-headers'],
    notes: [
      "--request-headers adds each request's headers. Values are masked, apart from a few non-secret headers such as Content-Type and Origin; the name is always shown.",
      'A missing header name was not sent, unless the row says its headers were not captured or its list is incomplete. A request with no response status (pending, failed or blocked) is always incomplete.',
      'Desktop pages only. A server that drives its own Chrome returns its rows unchanged, unmasked.'
    ]
  },
  {
    path: ['browser', 'dblclick'],
    retiredPaths: [['dblclick']],
    summary: 'Double-click element by ref or CSS/XPath selector',
    usage:
      'orca browser dblclick (--element <ref|selector> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree']
  },
  {
    path: ['browser', 'forward'],
    retiredPaths: [['forward']],
    summary: 'Navigate forward in browser history',
    usage: 'orca browser forward [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'scrollintoview'],
    retiredPaths: [['scrollintoview']],
    summary: 'Scroll element into view',
    usage:
      'orca browser scrollintoview (--element <ref|selector> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'element', 'selector', 'worktree']
  },
  {
    path: ['browser', 'get'],
    retiredPaths: [['get']],
    summary: 'Get element property (text, html, value, url, title, count, box)',
    usage:
      'orca browser get --what <property> [--element <ref|selector> | --selector <css|xpath>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'what', 'element', 'selector', 'worktree']
  },
  {
    path: ['browser', 'is'],
    retiredPaths: [['is']],
    summary: 'Check element state (visible, enabled, checked)',
    usage:
      'orca browser is --what <state> (--element <ref|selector> | --selector <css|xpath>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'what', 'element', 'selector', 'worktree']
  },
  {
    path: ['browser', 'inserttext'],
    retiredPaths: [['inserttext']],
    summary: 'Insert text without key events',
    usage: 'orca browser inserttext --text <text> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'text', 'worktree']
  },
  {
    path: ['browser', 'find'],
    retiredPaths: [['find']],
    summary: 'Find element by semantic locator and perform action',
    usage:
      'orca browser find --locator <type> --value <text> --action <action> [--text <text>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'locator', 'value', 'action', 'text', 'worktree']
  },
  {
    path: ['browser', 'set', 'device'],
    retiredPaths: [['set', 'device']],
    summary: 'Emulate a device',
    usage: 'orca browser set device --name <device> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'worktree']
  },
  {
    path: ['browser', 'set', 'offline'],
    retiredPaths: [['set', 'offline']],
    summary: 'Toggle offline mode',
    usage: 'orca browser set offline [--state <on|off>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'state', 'worktree'],
    notes: [
      'If Chromium stays open after an orcad crash, run orca browser set offline --state off to reconnect or use --state on to keep it offline.'
    ]
  },
  {
    path: ['browser', 'set', 'headers'],
    retiredPaths: [['set', 'headers']],
    summary: 'Set extra HTTP headers',
    usage: 'orca browser set headers --headers <json> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'headers', 'worktree']
  },
  {
    path: ['browser', 'set', 'credentials'],
    retiredPaths: [['set', 'credentials']],
    summary: 'Set HTTP auth credentials',
    usage:
      'orca browser set credentials --user <user> --pass <pass> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'user', 'pass', 'worktree']
  },
  {
    path: ['browser', 'set', 'media'],
    retiredPaths: [['set', 'media']],
    summary:
      'Set color scheme and reduced motion preferences (omitted ones reset to no preference)',
    usage:
      'orca browser set media [--color-scheme <dark|light>] [--reduced-motion <reduce|no-preference>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'color-scheme', 'reduced-motion', 'worktree']
  },
  {
    path: ['browser', 'clipboard', 'read'],
    retiredPaths: [['clipboard', 'read']],
    summary: 'Read clipboard contents',
    usage: 'orca browser clipboard read [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'clipboard', 'write'],
    retiredPaths: [['clipboard', 'write']],
    summary: 'Write text to clipboard',
    usage: 'orca browser clipboard write --text <text> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'text', 'worktree']
  },
  {
    path: ['browser', 'dialog', 'accept'],
    retiredPaths: [['dialog', 'accept']],
    summary: 'Accept a browser dialog',
    usage: 'orca browser dialog accept [--text <text>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'text', 'worktree']
  },
  {
    path: ['browser', 'dialog', 'dismiss'],
    retiredPaths: [['dialog', 'dismiss']],
    summary: 'Dismiss a browser dialog',
    usage: 'orca browser dialog dismiss [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'storage', 'local', 'get'],
    retiredPaths: [['storage', 'local', 'get']],
    summary: 'Get a localStorage value by key',
    usage: 'orca browser storage local get --key <key> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'worktree']
  },
  {
    path: ['browser', 'storage', 'local', 'set'],
    retiredPaths: [['storage', 'local', 'set']],
    summary: 'Set a localStorage value',
    usage:
      'orca browser storage local set --key <key> --value <value> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'value', 'worktree']
  },
  {
    path: ['browser', 'storage', 'local', 'clear'],
    retiredPaths: [['storage', 'local', 'clear']],
    destructive: true,
    summary: 'Clear all localStorage',
    usage: 'orca browser storage local clear [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'storage', 'session', 'get'],
    retiredPaths: [['storage', 'session', 'get']],
    summary: 'Get a sessionStorage value by key',
    usage: 'orca browser storage session get --key <key> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'worktree']
  },
  {
    path: ['browser', 'storage', 'session', 'set'],
    retiredPaths: [['storage', 'session', 'set']],
    summary: 'Set a sessionStorage value',
    usage:
      'orca browser storage session set --key <key> --value <value> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'value', 'worktree']
  },
  {
    path: ['browser', 'storage', 'session', 'clear'],
    retiredPaths: [['storage', 'session', 'clear']],
    destructive: true,
    summary: 'Clear all sessionStorage',
    usage: 'orca browser storage session clear [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['browser', 'download'],
    retiredPaths: [['download']],
    summary: 'Download a file by clicking a selector',
    usage: 'orca browser download --selector <ref> --path <path> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'selector', 'path', 'worktree']
  },
  {
    path: ['browser', 'highlight'],
    retiredPaths: [['highlight']],
    summary: 'Highlight an element by selector',
    usage: 'orca browser highlight --selector <ref> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'selector', 'worktree']
  }
])
