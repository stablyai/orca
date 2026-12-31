export const FLAG_HELP_TEXT: Record<string, string> = {
  org: '--org <id|name>        Organization to use when your Orca account has more than one',
  switch: '--switch               Replace the Orca account this host is already signed in to',
  'external-worktree-visibility':
    '--external-worktree-visibility show|hide|inherit  Override or inherit non-Orca worktree visibility',
  upstream: "--upstream none       Clear this repo's GitHub project link",
  'browser-profile':
    '--browser-profile <id>|inherit  Browser profile for new tabs in this repo, or inherit the Browser setting',
  agent: '--agent <id>          Launch a known TUI agent in the first terminal',
  'agent-wait': "--agent-wait           Add each agent row's terminal wait verdict to JSON output",
  'base-branch': '--base-branch <ref>    Base branch/ref to create the worktree from',
  command: '--command <text>       Command to run in the terminal on startup',
  comment: '--comment <text>       Comment stored in Orca metadata',
  cursor: '--cursor <n>           Line cursor from a previous read (returns only new output)',
  action: '--action <name>       Secondary accessibility action name',
  activate: '--activate             Reveal the new worktree in the Orca app',
  app: '--app <app>            App name, bundle ID, or pid:N',
  'allow-system-shortcut':
    '--allow-system-shortcut Send a quit, log out or lock shortcut that is refused by default',
  direction:
    '--direction <dir>      Direction: up|down|left|right for scroll, horizontal|vertical for split',
  'display-name': '--display-name <name>  Override the Orca display name',
  environment:
    "--environment <selector> Run against a saved paired Orca server (id or name), a WSL host it relays (the `relayed-wsl:` selector `orca host list --include-wsl` prints), or `local` for this machine's own Orca over ORCA_ENVIRONMENT/ORCA_PAIRING_CODE; terminal handles belong to the server that issued them",
  'pairing-code':
    '--pairing-code <code>  Run against a remote Orca server using an orca://pair?... code',
  'element-index': '--element-index <n>   Element index from get-app-state',
  title: '--title <text>         Custom title for the terminal tab (omit to reset)',
  enter: '--enter                Append Enter after sending text',
  'wait-submit':
    '--wait-submit <seconds> Wait up to this long to see the prompt start a turn; never resends',
  'retry-request':
    '--retry-request <id>  Reissue an earlier request by its ID; replays its result instead of repeating it',
  'retry-launch':
    '--retry-launch <operationId> Re-issue a lost agent launch with the operation ID from its error',
  focus: '--focus                Reveal the created terminal session in Orca',
  headless:
    '--headless             On a server or SSH host, open the tab in its own headless browser',
  'on-this-device':
    "--on-this-device       Open the tab in the Orca desktop here, on this computer's network",
  'from-element-index': '--from-element-index <n> Source element index from get-app-state',
  'from-x': '--from-x <x>           Source window-local x coordinate',
  'from-y': '--from-y <y>           Source window-local y coordinate',
  help: '--help                 Show this help message',
  'include-wsl': '--include-wsl         Ask paired desktops for their WSL hosts',
  'include-visual-layouts': '--include-visual-layouts Include tab and pane topology in JSON output',
  interrupt: '--interrupt            Send as an interrupt-style input when supported',
  'keep-open': '--keep-open            Stay open after the worker finishes',
  'spec-file': '--spec-file <path|->  Read the spec from a file or stdin',
  id: '--id <id>             Identifier for a target item or permission',
  issue: '--issue <number|null>  Linked GitHub issue number',
  'gitlab-issue':
    '--gitlab-issue <number|url|null> Linked GitLab issue number or URL; null clears on set',
  'gitlab-mr':
    '--gitlab-mr <number|url|null> Linked GitLab merge request number or URL; null clears on set',
  'linear-issue':
    '--linear-issue <id|url|null> Linked Linear issue identifier or URL; null clears on set',
  json: '--json                 Emit machine-readable JSON',
  key: '--key <key>            Key argument for this command',
  limit: '--limit <n>            Maximum number of rows to return',
  local: '--local                Target the current project instead of the global install',
  skill: '--skill <name>         Bundled skill to act on; repeat for several',
  'max-elements': '--max-elements <n>    Show at most n elements of the accessibility tree',
  member:
    '--member <id-or-name>  Git repository member to include in a Multi-Repo Project workspace; repeat for several',
  mode: '--mode <mode>          Mode such as edit, diff, or both',
  model: '--model <id>          Provider model id for a new agent launch',
  effort: '--effort <level>      Reasoning effort for the selected model',
  'mouse-button': '--mouse-button <btn>   Mouse button: left, right, or middle',
  modifiers: '--modifiers <chord>  Modifier keys held only for this click',
  name: '--name <name>          Name for the new worktree or automation',
  'no-parent': '--no-parent            Force no parent lineage for unrelated work',
  'no-screenshot': '--no-screenshot       Skip screenshot capture after the operation',
  'screenshot-format': '--screenshot-format <png|jpeg> Screenshot image format (default png)',
  'screenshot-scale':
    '--screenshot-scale <n> At most n screenshot pixels per window point; 1 drops Retina detail',
  'screenshot-max-edge': '--screenshot-max-edge <px> Shrink the screenshot so its longer side fits',
  pages: '--pages <n>           Number of scroll pages',
  'parent-worktree':
    '--parent-worktree <selector> Parent worktree selector such as identity:<identity>, id:<repo-id>::<path>, folder:<id>, name:<displayName>, branch:<branch>, issue:<number>, path:<path>, or active/current',
  'parent-environment':
    "--parent-environment <environment> Environment holding --parent-worktree: local, or a saved environment id or name (default: the worktree's own)",
  path: '--path <path>          Path argument for the command',
  pr: '--pr <number|null>     Linked GitHub pull request number; null clears on set',
  prompt: '--prompt <text>        Prompt text for agent-backed commands',
  query: '--query <text>        Search text for matching refs',
  ref: '--ref <ref>            Base ref to persist for the repo',
  repo: '--repo <selector>      Repo selector such as id:<id>, name:<name>, or path:<path>',
  'restore-window':
    "--restore-window     Bring the target window forward and use foreground input; takes over the user's screen, so ask the user first",
  session: '--session <id>        Snapshot namespace for a related computer-use workflow',
  setup: '--setup run|skip|inherit Setup policy for repo-defined setup hooks',
  surface:
    '--surface chat|terminal Start the agent as a chat or in a terminal, instead of your setting',
  shell: '--shell <shell>        Windows shell the terminal itself runs as',
  terminal: '--terminal <handle>  Runtime-issued terminal handle',
  text: '--text <text>          Text payload to send or type',
  'text-stdin': '--text-stdin           Read text payload from stdin',
  'task-id': '--task-id <id>        Task id to include in orchestration payload JSON',
  'task-title': '--task-title <text>    Concise title for an orchestration task',
  'dispatch-id': '--dispatch-id <id>    Dispatch id to include in orchestration payload JSON',
  'execution-host':
    '--execution-host <id> Execution host id filter (e.g. local, ssh:<id>, runtime:<id> from `orca worktree list --json`)',
  'files-modified': '--files-modified <csv> Comma-separated files for orchestration payload JSON',
  'report-path': '--report-path <path>  Report path to include in orchestration payload JSON',
  phase: '--phase <text>        Worker phase to include in orchestration payload JSON',
  'timeout-ms': '--timeout-ms <ms>     Maximum wait time before timing out',
  'to-element-index': '--to-element-index <n> Destination element index from get-app-state',
  'to-x': '--to-x <x>             Destination window-local x coordinate',
  'to-y': '--to-y <y>             Destination window-local y coordinate',
  worktree:
    '--worktree <selector>  Worktree selector such as identity:<identity>, id:<repo-id>::<path>, folder:<id> (where the command takes folder workspaces), name:<displayName>, branch:<branch>, issue:<number>, path:<path>, or active/current',
  workspace: '--workspace <selector> Existing worktree selector for automation runs',
  'workspace-status':
    '--workspace-status <id> Board status id (defaults: todo, in-progress, in-review, completed)',
  staged: '--staged               Open staged source-control changes',
  provider: '--provider <agent>     Agent id such as codex, claude, or antigravity',
  'source-context':
    '--source-context <json|null> Explicit TaskSourceContext for automation task/provider data',
  trigger: '--trigger <schedule>   Automation schedule preset, cron, or RRULE',
  schedule: '--schedule <schedule>  Alias for --trigger',
  time: '--time <HH:MM>        Time used with daily/weekdays/weekly presets',
  day: '--day <0-6>           Day used with weekly preset, Sunday=0',
  timezone:
    '--timezone <tz>       IANA timezone its times are in on every host (default: host clock)',
  enabled: '--enabled              Enable the automation',
  disabled: '--disabled             Disable the automation',
  current: '--current              Use the current Orca worktree linked Linear issue',
  comments: '--comments             Include threaded Linear comments',
  children: '--children             Include recursive child issues',
  depth: '--depth <n>            Child issue depth for --children/--full',
  attachments: '--attachments          Include attachment metadata and URLs',
  relations: '--relations            Include blocking, related, and duplicate links',
  activity: '--activity             Include issue field-change history',
  full: '--full                 Include all supported V1 issue context within caps',
  'full-tree':
    '--full-tree           Return the whole accessibility tree instead of changes since the last snapshot',
  'reuse-session':
    '--reuse-session        Reuse the previous live session for existing-workspace runs',
  'fresh-session': '--fresh-session        Disable session reuse for future runs',
  'extra-agent-args':
    '--extra-agent-args=<args> Extra agent arguments for fresh runs; empty clears',
  'workspace-mode': '--workspace-mode <mode> existing or new-per-run',
  'missed-run-grace-minutes': '--missed-run-grace-minutes <n> Missed-run grace window',
  'value-stdin': '--value-stdin          Read value payload from stdin',
  'window-id': '--window-id <id>      Target a window id from list-windows',
  'window-index': '--window-index <n>   Target a window index from list-windows',
  element:
    '--element <ref|sel>    Element ref from snapshot (e.g. @e3), CSS selector, or xpath=//...',
  selector: '--selector <css|xpath> CSS selector or xpath=//... (alias for --element)',
  url: '--url <url>            URL to navigate to',
  value: '--value <text>         Value to fill or select',
  input: '--input <text>         Text to type at current focus',
  expression: '--expression <js>     JavaScript expression to evaluate',
  amount: '--amount <pixels>      Scroll distance in pixels',
  index: '--index <n>            Tab index to switch to',
  page: '--page <id>            Stable browser page id from `orca browser tab list --json`',
  'expect-url':
    '--expect-url <url>     Fail before acting unless the page is at this exact absolute URL',
  profile: '--profile <id>        Browser profile id',
  'show-profile': '--show-profile        Include tab profile in text output',
  format: '--format <png|jpeg>    Screenshot image format',
  'grant-webhooks':
    '--grant-webhooks       Allow the paired runtime client to register, list, update, test and delete outbound webhooks',
  events: '--events <csv>         Comma-separated agent lifecycle event types',
  'active-only': '--active-only          Show only active enabled webhooks',
  'rotate-secret': '--rotate-secret        Generate and save a new signing secret',
  'secret-stdin': '--secret-stdin         Read custom whsec_ signing secret from stdin',
  'operation-id': '--operation-id <id>    Caller-scoped idempotency key for webhook registration',
  'clear-filters': '--clear-filters        Explicitly clear all event filters on the webhook',
  'clear-name': '--clear-name           Clear the webhook display name'
}
