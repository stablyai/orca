export const BROWSER_COMMAND_SCOPED_FLAG_HELP: Record<string, Record<string, string>> = {
  'browser cookie set': {
    name: '--name <name>          Cookie name',
    value: '--value <value>        Cookie value',
    path: '--path <path>          URL path the cookie applies to'
  },
  'browser cookie delete': {
    name: '--name <name>          Name of the cookie to delete',
    url: "--url <url>            URL whose host the cookie is sent to (default: the tab's URL)"
  },
  'browser identity set': {
    mode: '--mode <clean|native>  Browser identity to use'
  },
  'browser set device': {
    name: '--name <device>        Device to emulate, e.g. "iPhone 15"'
  },
  'browser cookie import': {
    from: '--from <family>        Source browser id or name from `orca browser cookie sources` (e.g. chrome)',
    'browser-profile':
      '--browser-profile <dir> Source browser profile directory from `orca browser cookie sources` (e.g. Default)',
    domain: '--domain <site>        Site domain to import cookies for; repeat for up to 10 sites'
  },
  'browser cookie refresh': {
    'include-changed': '--include-changed      Also refresh sites whose cookies changed in Orca'
  },
  'browser snapshot': {
    interactive:
      '--interactive          Only interactive elements (buttons, inputs, links); no page text',
    compact: '--compact              Drop empty structural nodes',
    depth: '--depth <n>            Limit the tree to n levels',
    selector: '--selector <css>       Snapshot only the element matching this CSS selector',
    urls: '--urls                 Include link URLs',
    delta: '--delta                Return only what changed since the last --delta snapshot',
    full: '--full                 Return the whole tree and reset the --delta baseline'
  },
  'browser screenshot': {
    'if-changed':
      '--if-changed           Skip saving when the page looks the same as the last capture',
    annotate: '--annotate             Label interactive elements; label [N] is ref @eN'
  },
  'browser exec': {
    command: '--command <text>       agent-browser command and arguments, e.g. "get text @e3"'
  },
  'browser wait': {
    selector: '--selector <sel>       Wait for an element by ref or CSS selector',
    timeout: '--timeout <ms>         How long to wait for the condition, or a plain pause',
    text: '--text <text>          Wait until this text appears on the page',
    url: '--url <pattern>        Wait until the page URL contains this text or matches a glob',
    load: '--load <state>         Wait for load or domcontentloaded (networkidle only on quiet pages)',
    fn: '--fn <js>              Wait until this JavaScript expression is truthy',
    state: '--state <state>        With --selector, wait for hidden or visible'
  },
  'browser download': {
    selector: '--selector <ref>       Element ref or CSS selector of the download link',
    path: '--path <path>          File path to save the download to'
  },
  'browser highlight': {
    selector: '--selector <ref|css>   Element ref or CSS selector to highlight'
  },
  'browser mouse click': {
    x: '--x <n>                Viewport CSS pixel x coordinate (matches getBoundingClientRect())',
    y: '--y <n>                Viewport CSS pixel y coordinate (matches getBoundingClientRect())',
    button: '--button <btn>         Mouse button: left (default), right, or middle'
  },
  'browser mouse move': {
    x: '--x <n>                Viewport CSS pixel x coordinate (matches getBoundingClientRect())',
    y: '--y <n>                Viewport CSS pixel y coordinate (matches getBoundingClientRect())'
  },
  'browser mouse down': {
    x: '--x <n>                Optional viewport CSS pixel x coordinate (requires --y)',
    y: '--y <n>                Optional viewport CSS pixel y coordinate (requires --x)',
    button: '--button <btn>         Mouse button: left (default), right, middle, back, or forward'
  },
  'browser mouse up': {
    x: '--x <n>                Optional viewport CSS pixel x coordinate (requires --y)',
    y: '--y <n>                Optional viewport CSS pixel y coordinate (requires --x)',
    button: '--button <btn>         Mouse button: left (default), right, middle, back, or forward'
  },
  'browser tab switch': {
    focus:
      '--focus                Show the switched browser tab in its worktree without switching worktrees'
  },
  'browser tab create': {
    focus:
      '--focus                Show the new browser tab in its worktree without switching worktrees'
  },
  'browser tab close': {
    index: '--index <n>            Tab index to close'
  }
}
