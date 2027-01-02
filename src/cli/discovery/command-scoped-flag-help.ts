import { COMPUTER_WAIT_DEFAULT_TIMEOUT_MS } from '../../shared/computer/computer-wait-timeout'
import { BROWSER_COMMAND_SCOPED_FLAG_HELP } from './browser-command-flag-help'
import { LINEAR_COMMAND_SCOPED_FLAG_HELP } from './linear-command-flag-help'
import { ORCHESTRATION_COMMAND_SCOPED_FLAG_HELP } from './orchestration-command-flag-help'

// File focus differs from terminal create's shared --focus help.
const FILE_OPEN_FOCUS_HELP =
  "--focus                Bring the user to the file (switches Orca's window to its worktree)"

const BOT_ITEM_TITLE_HELP = "--title <text>         The item's title"

const BOT_ITEM_FORCE_HELP =
  '--force                Close the item even if an open or draft PR, live worker or active wait is linked'

const SLACK_RECIPIENT_REF_HELP =
  '--ref <ref>            Slack place, message or @person; also accepted positionally'

const AGENT_ID_FLAG_HELP =
  "--id <id>              The agent's orca_session_id: ID; also accepted positionally"

const SKILLS_FORCE_FLAG_HELP =
  '--force                Replace skipped copies where possible, moving each to ~/.agents/.orca-skill-backups first.'

const COMMAND_SCOPED_FLAG_HELP: Record<string, Record<string, string>> = {
  'bot change': {
    file: '--file soul|memory     What to change; also accepted positionally',
    old: "--old <lines>          Whole lines to change or remove, as they stand there; --old='---' for a line that starts with --",
    new: '--new <lines>          What stands there instead, or what to add',
    title:
      '--title <text>         The change in 2 to 4 words (at most 25 characters), lowercase unless a name: keep reports shorter',
    why: '--why <text>           Who wants it and what for, in one sentence (at most 120 characters)',
    request:
      '--request <id>         Send a new version of the request, by the id in the answer you got'
  },
  'bot item add': {
    title: BOT_ITEM_TITLE_HELP,
    for: '--for bot:<name>       Make the item for another bot'
  },
  'bot item set': {
    title: BOT_ITEM_TITLE_HELP,
    comment: '--comment <text>       Add a comment with this change',
    'expected-version': '--expected-version <n> Only write if the item is still at this version',
    force:
      '--force                Close the item even if open work is linked (with --status done or canceled)'
  },
  'bot item comment': { text: "--text <text>          The comment's text" },
  'bot item done': { force: BOT_ITEM_FORCE_HELP },
  'bot item cancel': { force: BOT_ITEM_FORCE_HELP },
  'bot item link': { ref: '--ref <ref>            A worker, PR, URL or file to link' },
  'bot item list': { cursor: '--cursor <c>           Cursor printed with the previous page' },
  'bot create': {
    name: '--name <name>          Name for the new bot',
    agent:
      "--agent <agent>        Agent the new bot runs on (default: the proposing bot's own agent)"
  },
  'bot set': { agent: "--agent <agent>        The bot's new default agent" },
  'bot connectors': {
    workspace: '--workspace <org>      GitHub org to connect, with --offer github'
  },
  'bot look-around set': {
    focus: '--focus <text>         What the bot looks for (pass "" to clear)'
  },
  'bot composio setup': {
    app: '--app <slug>           Composio app slug',
    name: '--name <app name>      App name to show on the card, with --app'
  },
  'bot google-setup start': {
    mode: '--mode <mode>          Where the owner clicks through setup: guide-here (default) or guide-browser; only the owner can pick do-it-for-me, on the card'
  },
  'agent list': {
    state: '--state <state>        Only agents in this state: working, blocked, waiting or done'
  },
  'agent show': { id: AGENT_ID_FLAG_HELP },
  'agent read': {
    id: AGENT_ID_FLAG_HELP,
    limit: '--limit <n>            Newest entries to return (default 20, at most 100)'
  },
  'agent send': {
    id: AGENT_ID_FLAG_HELP,
    text: '--text <text>          The message to send',
    now: '--now                  Steer the running turn instead of queueing behind it',
    'retry-request':
      '--retry-request <id>   Replay the send with this request ID; never sends twice'
  },
  'agent wait': {
    'request-id': '--request-id <id>      The request ID `orca agent send` printed',
    timeout: '--timeout <seconds>    How long to wait (default 60, at most 600)'
  },
  'emulator tap': {
    label:
      '--label <text>         Element label: exact text, or one full line of a multi-line label'
  },
  'emulator wait': {
    label:
      '--label <text>         Element label: exact text, or one full line of a multi-line label',
    gone: '--gone                 Wait until no element with the label is on screen'
  },
  'emulator gesture': {
    points: '--points <json>        Touch points JSON (see Notes); also accepted positionally'
  },
  'browser extension reload': {
    'extension-id':
      '--extension-id <id>   Installed unpacked extension ID; also accepted positionally',
    path: '--path <folder>        Source folder of exactly one installed unpacked extension'
  },
  'reference add': {
    url: '--url <url-or-jira-key> Full review/issue URL or Jira key; use positionals or repeated --url',
    'reference-site': '--reference-site <id> Jira site for bare keys; see orca jira connection'
  },
  'reference remove': {
    url: '--url <url>            Full review or issue URL; pass all URLs positionally or all as repeated --url',
    key: '--key <key>            Opaque key from reference list; repeat for several'
  },
  'computer get-app-state': {
    'element-index':
      '--element-index <n>   Read only this element and its descendants, including any the window snapshot cut off',
    query:
      '--query <text>        Show only elements whose line contains this text, with their ancestors'
  },
  'computer launch-app': {
    activate: '--activate            Start the app in front; only when the user asked for it'
  },
  'computer wait': {
    text: '--text <text>          Wait until an element line contains this text',
    enabled:
      '--enabled <text>       Wait until elements containing this text exist and none is disabled',
    'window-title':
      "--window-title <text>  Wait until one of the app's windows has this in its title",
    timeout: `--timeout <ms>         How long to wait before failing with wait_timeout (default ${COMPUTER_WAIT_DEFAULT_TIMEOUT_MS})`
  },
  'reference find': {
    query: '--query <url-or-key>   Full URL or native issue key such as STA-1234',
    repo: '--repo <selector>      Filter by workspace repository membership',
    'include-archived': '--include-archived     Include archived workspaces',
    limit: '--limit <n>            Maximum matching workspaces (default 50)'
  },
  'worktree create': {
    'parent-worktree':
      '--parent-worktree <selector> Parent selector such as identity:<identity>, active/current, id:<repo-id>::<path>, branch:<branch>, issue:<number>, path:<path>, folder:<id>, or worktree:<worktreeId>',
    branch: '--branch <name>        Git branch name to use instead of the prefixed default',
    reference:
      '--reference <url-or-jira-key> Attach an issue/review URL or Jira key; repeat for several',
    'reference-site': '--reference-site <id> Jira site for bare keys; see orca jira connection',
    pr: '--pr <number>          Linked GitHub pull request number',
    'gitlab-issue': '--gitlab-issue <number|url> Linked GitLab issue in the source project',
    'gitlab-mr': '--gitlab-mr <number|url> Linked GitLab merge request in the source project',
    project:
      '--project <id-or-name> Create on a ready host setup of this project instead of naming --repo',
    host: '--host <host>          Host for --project or --project-host-setup when it is set up on more than one host',
    'project-host-setup':
      '--project-host-setup <id> Create on this project host setup (see orca project setups)',
    'run-hooks':
      '--run-hooks            Legacy alias for --setup run that also reveals the worktree'
  },
  'skills get': {
    full: '--full                 Print the full guide with bundled references',
    reference: '--reference <name>     Print one bundled reference by name',
    references: '--references           List the bundled reference names for a topic'
  },
  'plugin create': {
    template: '--template <name>      Template to scaffold from (see Usage)',
    publisher: '--publisher <name>     Repository owner; only for Orca older than 1.4.246',
    id: '--id <id>              Plugin id (default: the folder name)',
    name: '--name <display name>  Plugin name shown in Orca'
  },
  'host name': {
    name: '--name <name>          Name reported to clients by the selected runtime'
  },
  'environment add': {
    name: '--name <name>          Local name for this server, used with --environment',
    'pairing-code': '--pairing-code <code>  Pairing code for the server you want to save'
  },
  'environment update': {
    force: '--force                Restart over running terminals instead of deferring the update',
    yes: '--yes                  With --force, accept that uncounted terminals the server runs itself end'
  },
  'environment recover': {
    'accept-changed-state':
      '--accept-changed-state Restore the prelaunch snapshot over state a rejected build changed',
    yes: '--yes                  Confirm discarding what the rejected build changed'
  },
  'environment stop': {
    yes: '--yes                  Confirm stopping the server and unlinking it from this machine'
  },
  serve: {
    force:
      '--force                Try to start anyway when serve refuses because an earlier start failed (see Notes)'
  },
  'project setup-delete': {
    force:
      '--force                Remove the setup even if the project has open terminals or saved workspace details'
  },
  'serve service install': {
    command: '--command <path>       Absolute path to the orca command the service runs (see Notes)'
  },
  'emulator exec': {
    command:
      '--command <cmd>        serve-sim command on iOS (e.g. "tap 0.5 0.7"), adb shell command on Android'
  },
  'plugin catalog add': {
    ref: '--ref <branch>         Catalog branch to use (default main)'
  },
  'automations runs': {
    cursor: '--cursor <cursor>      Cursor printed by the previous page (nextCursor in --json)'
  },
  'slack post': { ref: SLACK_RECIPIENT_REF_HELP },
  'slack attach': { ref: SLACK_RECIPIENT_REF_HELP },
  'slack canvas': { title: "--title <title>        The canvas's title" },
  'slack list': { title: "--title <title>        The Slack list's title" },
  'emulator attach': {
    split: '--split                Open the emulator tab in its own split'
  },
  'emulator kill': {
    'close-tab': '--close-tab            Also close the emulator tab'
  },
  'emulator shutdown': {
    'close-tab': '--close-tab            Also close the emulator tab'
  },
  'emulator close-tab': {
    tab: '--tab <id>             Emulator tab id, from `orca emulator tabs`'
  },
  'file open': {
    line: '--line <n>             Cursor line (1-based)',
    column: '--column <n>           Cursor column (1-based; requires --line)',
    focus: FILE_OPEN_FOCUS_HELP
  },
  'file diff': {
    focus: FILE_OPEN_FOCUS_HELP
  },
  'file open-changed': {
    focus: FILE_OPEN_FOCUS_HELP
  },
  'repo hide': {
    host: "--host <host>          Which host's copy to hide: local, ssh:<target-id>, runtime:<id>, or a host name"
  },
  'repo unhide': {
    host: "--host <host>          Which host's copy to show: local, ssh:<target-id>, runtime:<id>, or a host name"
  },
  'skills install': {
    agent: '--agent <names>        Comma-separated install targets; default is detected agents',
    force: SKILLS_FORCE_FLAG_HELP
  },
  'skills update': {
    agent:
      '--agent <names>        Comma-separated agents to update besides the shared copy; default is detected agents',
    force: SKILLS_FORCE_FLAG_HELP
  },
  'terminal wait': {
    for: '--for exit|tui-idle    Wait condition to satisfy'
  },
  'automations watch-pr': {
    for: '--for <length>         Deadline this long from now, like 45m, 2h or 1h30m, up to a year (default 2h; not with --by)'
  },
  'worktree rm': {
    force:
      '--force                Remove anyway: discards uncommitted and untracked files and unpushed submodule work, deletes a folder Git no longer tracks, and continues even if Orca cannot prove that stopped terminals and agent sessions exited; does not force branch deletion',
    'delete-branch':
      '--delete-branch        Also delete the local branch, only when Orca proves it is merged',
    'run-hooks': "--run-hooks            Run the repo's orca.yaml archive hook before removing",
    'allow-failed-archive-hook':
      '--allow-failed-archive-hook Remove anyway after the archive hook failed (requires --run-hooks)'
  },
  'worktree set': {
    unread: '--unread               Mark the workspace unread in the sidebar',
    read: '--read                 Mark the workspace read, clearing the unread dot'
  },
  search: {
    query: '--query <text>         Search text; also accepted as the positional argument',
    scope: '--scope <corpus>       conversation (user and assistant turns) or all (default)',
    fresh: '--fresh                Wait up to 5s for the host to reconcile its index first',
    limit: '--limit <n>            Hits per page (default 20, maximum 100)',
    cursor: '--cursor <cursor>      Opaque cursor printed by the previous page of this search',
    agent: '--agent <id>           Restrict to one agent; repeat for several',
    path: '--path <path>          Restrict to an execution-host path; repeat for several',
    since: '--since <iso>          Only sessions updated at or after this ISO 8601 timestamp',
    sort: '--sort <order>         relevance (default) or newest',
    debug: '--debug                Include the planner route the host used',
    'index-status': '--index-status         Report the index instead of searching'
  },
  ports: {
    all: '--all                  List every listener on the workspace host, not just this workspace'
  },
  'terminal close': {
    tab: '--tab                  Close the whole tab and wait for durable persistence'
  },
  'terminal set-pane-title': {
    title: '--title <text>         Custom title for one pane (pass "" to reset)'
  },
  'artifacts list': {
    cursor: '--cursor <cursor>      Opaque cursor returned by a previous artifacts page'
  },
  'account add': {
    agent:
      '--agent <id>           Account provider: claude, codex, opencode, devin, or muse (default claude)'
  },
  'agent models': {
    agent:
      '--agent <id>           Agent ID from orca agent installed (omit to list all installed agents)'
  },
  'chat rename': {
    session: '--session <id>        Chat session id (defaults to the chat this runs in)',
    name: '--name <text>         New name for the chat'
  },
  'computer hotkey': {
    key: '--key <key-combo>      Modifier chord with one key, e.g. CmdOrCtrl+A; a punctuation key is its unshifted character (CmdOrCtrl+, or CmdOrCtrl+Shift+/)'
  },
  'computer press-key': {
    key: '--key <key>            Single key: Return, Escape, Tab, Space, Backspace, Delete, Insert, Home, End, PageUp, PageDown, Left, Right, Up, Down, or one letter, digit or unshifted punctuation character'
  },
  'tab move': {
    focus: '--focus                Bring the destination window forward'
  },
  'lark post': {
    everyone: '--everyone             Put @All in front and notify the whole group'
  },
  ...ORCHESTRATION_COMMAND_SCOPED_FLAG_HELP,
  ...LINEAR_COMMAND_SCOPED_FLAG_HELP,
  ...BROWSER_COMMAND_SCOPED_FLAG_HELP
}

export function formatCommandScopedFlagHelp(command: string, flag: string): string | undefined {
  return COMMAND_SCOPED_FLAG_HELP[command]?.[flag]
}
