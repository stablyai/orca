import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const TARGET_FLAGS = [...GLOBAL_FLAGS, 'device', 'emulator', 'worktree'] as const
const CLOSE_TAB_NOTE =
  '--close-tab closes the emulator tab of every worktree using the device. If any is pinned, the command is refused with tab_pinned and nothing stops.'

export const EMULATOR_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['emulator', 'share'],
    summary: 'Share an attached Android device with desktops paired to a hub until Ctrl+C',
    usage: 'orca emulator share --environment <hub> --device <local-id> --name <display-name>',
    allowedFlags: [...GLOBAL_FLAGS, 'device', 'name']
  },
  {
    path: ['emulator', 'reverse'],
    summary: 'Manage TCP port mappings from one Android device to its ADB host',
    usage:
      'orca emulator reverse --device <adb-serial> [--device-port <port> --host-port <port> | --device-port <port> --remove] [--environment <device-host>] [--json]',
    booleanFlags: ['remove'],
    allowedFlags: [...GLOBAL_FLAGS, 'device', 'device-port', 'host-port', 'remove']
  },
  {
    path: ['emulator', 'list'],
    summary: "List the worktree's attached emulator sessions (iOS and Android)",
    rootHelp: { section: 'Mobile Emulator (iOS Simulator / Android)' },
    usage: 'orca emulator list [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['emulator', 'devices'],
    summary: 'List all emulator devices/AVDs across iOS and Android',
    usage:
      'orca emulator devices [--worktree <selector> | --environment <host> --from-workspace <local-worktree-id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'from-workspace']
  },
  {
    path: ['emulator', 'attach'],
    summary: 'Attach/start helper for a device and make it active for the worktree',
    rootHelp: {
      section: 'Mobile Emulator (iOS Simulator / Android)',
      args: '<device>',
      summary: 'Attach/start helper and make active for the worktree'
    },
    usage:
      'orca emulator attach [device] [--gpu <avd|auto|host>] [--worktree <selector>] [--focus] [--split [--direction horizontal|vertical] [--terminal <handle>]] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'worktree',
      'focus',
      'device',
      'gpu',
      'split',
      'direction',
      'terminal'
    ],
    booleanFlags: ['split'],
    positionalArgs: ['device'],
    notes: [
      '--gpu applies only when this command boots a named Android AVD: `avd` uses the renderer in the AVD config, `host` the host GPU, and `auto` the host GPU on macOS when the config sets no renderer (`hw.gpu.mode` is `auto` or missing), falling back to the AVD config if the emulator exits, and the AVD config otherwise. Omit it to use the setting in Settings > Mobile Emulator, which starts as `auto`. Running devices keep their renderer.',
      '--split opens the emulator tab in its own split beside --terminal, else beside your terminal; a tab that is already open stays where it is.',
      '--direction vertical puts them side by side (the default); --direction horizontal stacks them.'
    ]
  },
  {
    path: ['emulator', 'tap'],
    summary: 'Tap an element by its label, or at normalized 0..1 coords',
    rootHelp: { section: 'Mobile Emulator (iOS Simulator / Android)', args: '<x> <y>' },
    usage:
      'orca emulator tap <x> <y> [--device <id>] [--worktree <selector>] [--json]\n       orca emulator tap --label <text> [--device <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...TARGET_FLAGS, 'x', 'y', 'label'],
    positionalArgs: ['x', 'y']
  },
  {
    path: ['emulator', 'wait'],
    summary: 'Wait until an element with a label is on screen, or with --gone until it is not',
    rootHelp: {
      section: 'Mobile Emulator (iOS Simulator / Android)',
      args: '--label',
      summary: 'Wait until a label is on screen (--gone: until it is not)'
    },
    usage:
      'orca emulator wait --label <text> [--gone] [--timeout-ms <ms>] [--device <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...TARGET_FLAGS, 'label', 'gone', 'timeout-ms'],
    notes: ['Waits 10000 ms by default.']
  },
  {
    path: ['emulator', 'type'],
    summary: 'Type any text (Android without a stream: US ASCII)',
    rootHelp: { section: 'Mobile Emulator (iOS Simulator / Android)', args: '<text>' },
    usage:
      'orca emulator type (<text> [--device <id>] | --text-stdin --device <udid|serial>) [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'text', 'text-stdin', 'device', 'emulator', 'worktree'],
    positionalArgs: ['text'],
    notes: [
      "Use --text-stdin for a password. Orca keeps the text out of process arguments, Orca's own output and logs, and the clipboard. Screenshots, `orca emulator ax` and live viewers still show whatever the field shows.",
      '--text-stdin needs the exact UDID or serial of a running device, takes US keyboard text only, and on Android needs a live stream. One trailing newline is dropped.',
      'Success means the keys were sent, not that a field took them. Check with `orca emulator ax`.'
    ],
    examples: ['pass show test-app/login | orca emulator type --text-stdin --device <udid> --json']
  },
  {
    path: ['emulator', 'key'],
    summary: 'Press a keyboard key (Backspace, Enter, Tab, Escape, Delete, arrows)',
    rootHelp: { section: 'Mobile Emulator (iOS Simulator / Android)', args: '<key>' },
    usage: 'orca emulator key <key> [--device <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'key', 'device', 'emulator', 'worktree'],
    positionalArgs: ['key'],
    notes: [
      'Supported keys: Backspace, Delete, Enter, Tab, Escape, Space, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Home, End, PageUp, PageDown (case-insensitive; aliases include Return, Esc, Del, Up, Down, Left, Right).',
      'iOS sends a hardware keyboard event over the active stream, so it needs an attached session.',
      'Android sends the key over the live stream when attached, or with adb shell input keyevent.',
      'Success means the key was sent, not that the app acted on it. Check with `orca emulator ax`.'
    ],
    examples: ['orca emulator key Backspace --json']
  },
  {
    path: ['emulator', 'gesture'],
    summary: 'Send a multi-point gesture sequence',
    rootHelp: {
      section: 'Mobile Emulator (iOS Simulator / Android)',
      args: '<json>',
      summary: 'Send begin/move/end touch points'
    },
    usage: "orca emulator gesture '<json>' [--device <id>] [--worktree <selector>] [--json]",
    allowedFlags: [...GLOBAL_FLAGS, 'points', 'device', 'emulator', 'worktree'],
    positionalArgs: ['points'],
    notes: [
      '<json> is an array of 2 to 64 touch points, or {"points":[...]}; one point alone is rejected.',
      'Each point is {"type":"begin"|"move"|"end","x":<0..1>,"y":<0..1>}, top-left origin.',
      'Send begin, then any move points, then end. Orca paces the points; there is no delay field.',
      'iOS only: an optional integer "edge" marks a system edge gesture (0 none, 1 left, 2 top, 3 bottom, 4 right).'
    ],
    examples: [
      'orca emulator gesture \'[{"type":"begin","x":0.5,"y":0.8},{"type":"move","x":0.5,"y":0.4},{"type":"end","x":0.5,"y":0.2}]\' --json'
    ]
  },
  {
    path: ['emulator', 'button'],
    summary: 'Hardware button (home, side_button, etc.)',
    rootHelp: { section: 'Mobile Emulator (iOS Simulator / Android)', args: '<name>' },
    usage: 'orca emulator button <name> [--device <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...TARGET_FLAGS, 'name'],
    positionalArgs: ['name']
  },
  {
    path: ['emulator', 'rotate'],
    summary: 'Rotate device',
    rootHelp: {
      section: 'Mobile Emulator (iOS Simulator / Android)',
      args: '<o>',
      summary: 'Rotate device (portrait|landscape_left|...)'
    },
    usage: 'orca emulator rotate <orientation> [--device <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...TARGET_FLAGS, 'orientation'],
    positionalArgs: ['orientation']
  },
  {
    path: ['emulator', 'shake'],
    summary: 'Shake the device (iOS simulators and Android emulators)',
    rootHelp: { section: 'Mobile Emulator (iOS Simulator / Android)', summary: 'Shake the device' },
    usage: 'orca emulator shake [--device <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...TARGET_FLAGS]
  },
  {
    path: ['emulator', 'open-url'],
    summary: 'Open a web link or deep link on the device',
    rootHelp: { section: 'Mobile Emulator (iOS Simulator / Android)', args: '<url>' },
    usage: 'orca emulator open-url <url> [--device <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'url', 'device', 'emulator', 'worktree'],
    positionalArgs: ['url'],
    notes: [
      'Quote the URL in your shell. Fails with `emulator_url_unhandled` when no app on the device opens it.'
    ],
    examples: ["orca emulator open-url 'myapp://orders/42?tab=items' --json"]
  },
  {
    path: ['emulator', 'screenshot'],
    summary: 'Save a full-resolution PNG of the device screen and print its path',
    rootHelp: {
      section: 'Mobile Emulator (iOS Simulator / Android)',
      summary: 'Save a PNG of the device screen and print its path'
    },
    usage:
      'orca emulator screenshot [--out <path>] [--device <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'out', 'device', 'emulator', 'worktree'],
    notes: [
      'The file is saved on the computer running this command, also when the device is on a paired server.',
      'Without --out it goes to a temporary folder, where later screenshots remove files over a day old.'
    ]
  },
  {
    path: ['emulator', 'exec'],
    summary:
      'Raw passthrough (e.g. orca emulator exec --command "tap 0.5 0.7" or "ca-debug blended on")',
    rootHelp: {
      section: 'Mobile Emulator (iOS Simulator / Android)',
      args: '--command',
      summary: 'Raw serve-sim subcommand passthrough (no "serve-sim" prefix)'
    },
    usage: 'orca emulator exec --command <cmd> [--device <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'command', 'device', 'emulator', 'worktree']
  },
  {
    path: ['emulator', 'kill'],
    destructive: true,
    summary: 'Stop helper for device',
    rootHelp: { section: 'Mobile Emulator (iOS Simulator / Android)' },
    usage: 'orca emulator kill [--device <id>] [--worktree <selector>] [--close-tab] [--json]',
    allowedFlags: [...TARGET_FLAGS, 'close-tab'],
    booleanFlags: ['close-tab'],
    notes: [CLOSE_TAB_NOTE]
  },
  {
    path: ['emulator', 'shutdown'],
    destructive: true,
    summary: 'Stop helper and shut down the simulator device',
    usage:
      'orca emulator shutdown [--device <id>] [--emulator <id>] [--worktree <selector>] [--close-tab] [--json]',
    allowedFlags: [...TARGET_FLAGS, 'close-tab'],
    booleanFlags: ['close-tab'],
    notes: [CLOSE_TAB_NOTE]
  },
  {
    path: ['emulator', 'tabs'],
    summary: 'List open emulator tabs, including those with no device attached',
    rootHelp: {
      section: 'Mobile Emulator (iOS Simulator / Android)',
      summary: 'List open emulator tabs'
    },
    usage: 'orca emulator tabs [--worktree <selector>|all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['emulator', 'close-tab'],
    destructive: true,
    summary: "Close a worktree's emulator tab, or one tab by id",
    rootHelp: {
      section: 'Mobile Emulator (iOS Simulator / Android)',
      summary: 'Close the emulator tab'
    },
    usage: 'orca emulator close-tab [<tabId>] [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'tab', 'worktree'],
    valueFlags: ['tab'],
    positionalArgs: ['tab'],
    notes: [
      'Works like closing the tab in Orca: unless someone else still watches the session, it ends and a device Orca booted shuts down.',
      'If any of the tabs is pinned, nothing is closed (tab_pinned).'
    ]
  },
  {
    path: ['emulator', 'install'],
    summary:
      'Install an Android .apk or iOS simulator .app (--upload and --on-client require an APK)',
    booleanFlags: ['on-client', 'upload'],
    usage:
      'orca emulator install <path> [--upload --environment <device-host-or-hub> --device <id>] [--on-client --environment <build-host> --worktree <selector> --device <id>] [--reinstall] [--device <id>] [--json]',
    allowedFlags: [...TARGET_FLAGS, 'path', 'reinstall', 'on-client', 'upload'],
    positionalArgs: ['path']
  },
  {
    path: ['emulator', 'launch'],
    summary: 'Launch an app by Android package (and optional activity) or iOS bundle id',
    usage: 'orca emulator launch <package|bundleId> [--activity <name>] [--device <id>] [--json]',
    allowedFlags: [...TARGET_FLAGS, 'package', 'activity'],
    positionalArgs: ['package']
  },
  {
    path: ['emulator', 'permissions'],
    summary: 'Grant/revoke an Android runtime permission, or reset all runtime grants',
    usage:
      'orca emulator permissions <grant|revoke> <package> <permission> [--device <id>] [--json]\n       orca emulator permissions reset [--device <id>] [--json]',
    allowedFlags: [...TARGET_FLAGS, 'op', 'package', 'permission'],
    positionalArgs: ['op', 'package', 'permission']
  },
  {
    path: ['emulator', 'ax'],
    summary: 'Dump the accessibility tree with 0..1 frames (Android uiautomator; iOS serve-sim AX)',
    usage: 'orca emulator ax [--device <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...TARGET_FLAGS]
  },
  {
    path: ['emulator', 'logcat'],
    summary: 'Capture a one-shot logcat dump from the Android device',
    usage: 'orca emulator logcat [--lines <n>] [--device <id>] [--worktree <selector>] [--json]',
    allowedFlags: [...TARGET_FLAGS, 'lines']
  }
]
