import { COMPUTER_WAIT_DEFAULT_TIMEOUT_MS } from '../../shared/computer/computer-wait-timeout'

// File focus differs from terminal create's shared --focus help.
const FILE_OPEN_FOCUS_HELP =
  "--focus                Bring the user to the file (switches Orca's window to its worktree)"

const BOT_ITEM_TITLE_HELP = "--title <text>         The item's title"

const BOT_ITEM_FORCE_HELP =
  '--force                Close the item even if an open or draft PR, live worker or active wait is linked'

const AGENT_ID_FLAG_HELP =
  "--id <id>              The agent's orca_session_id: ID; also accepted positionally"

const SKILLS_FORCE_FLAG_HELP =
  '--force                Replace skipped copies where possible, moving each to ~/.agents/.orca-skill-backups first.'

const COMMAND_SCOPED_FLAG_HELP: Record<string, Record<string, string>> = {
  'bot context': {
    bot: '--bot <name>           Target bot by name or id (default: calling bot chat)',
    run: '--run <run_id>         Narrow workers to one orchestration Run',
    here: '--here                 Only items belonging to the calling chat',
    all: '--all                  Include closed items and released workers',
    'include-remote':
      '--include-remote       Include paired-server worktrees and remote worker observations',
    limit: '--limit <1-100>        Maximum rows per section (1-100)',
    'items-cursor': '--items-cursor <c>     Continuation cursor for the items section',
    'workers-cursor': '--workers-cursor <c>   Continuation cursor for the workers section'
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
  'emulator gesture': {
    points: '--points <json>        Touch points JSON (see Notes); also accepted positionally'
  },
  'extension reload': {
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
    force: SKILLS_FORCE_FLAG_HELP
  },
  'terminal wait': {
    for: '--for exit|tui-idle    Wait condition to satisfy'
  },
  'automations watch-pr': {
    for: '--for <length>         Deadline this long from now, like 45m, 2h or 1h30m, up to a year (default 2h; not with --by)'
  },
  'orchestration check': {
    format: '--format               Also render the returned rows as local text'
  },
  'orchestration send': {
    to: '--to <address>         Recipient: run:<id>, dispatch:<id>, bot:<name>, @group, term_..., or orca_session_id:... (workers default to coordinator)',
    chat: '--chat <id|new>        With --to bot:<name>, land in that chat, or new to start one, which needs --type handoff or --type question (default: Home Chat)',
    item: '--item <n>             With --to bot:<name>, target the chat owning item <n>; with a finished dispatch, start a follow-up for it',
    for: '--for <message_id>     With --to dispatch:<id>, link the worker to a question you are directing it to answer',
    file: '--file <path>          With --to bot:<name> --item <n>, send this file too (repeatable; not with --type status)',
    on: '--on <server>          Mail a terminal, chat agent or bot:<name> on a paired Orca server (do not use --environment)',
    'on-client': '--on-client <computer> Mail a bot on a paired computer',
    run: '--run <run_id>         Run ID when not inferred from caller or recipient',
    subject: '--subject <text>       Message subject (required)',
    body: '--body <text>          Message body text',
    'body-file':
      '--body-file <path|->   Read message body from a file or stdin (avoids shell quoting)',
    type: '--type <type>          status (default, except --to bot:<name> without --on or --on-client, which needs an explicit --type handoff, question or status), dispatch, worker_done, merge_ready, escalation, handoff, decision_gate, or question',
    priority: '--priority <level>     Message priority: normal, high, or urgent',
    delivery:
      '--delivery <queue|immediate> Default: queue; immediate refuses busy, held, or settled local workers',
    'thread-id': '--thread-id <id>       Thread or parent message ID',
    payload:
      '--payload <json>       Raw structured payload JSON (prefer --task-id/--dispatch-id/--outcome)',
    'dispatch-capability': '--dispatch-capability <token> Dispatch capability token (legacy hosts)',
    outcome: '--outcome <result>     Required with --type worker_done: succeeded or failed'
  },
  'orchestration dispatch-show': {
    from: '--from <handle>        Coordinator handle the --preamble preview names (defaults to this chat or terminal)'
  },
  'orchestration worker-start': {
    for: '--for <message_id>     Link the worker to a question you are starting it to answer',
    item: '--item <n>             Link this worker to existing bot item <n> (mutually exclusive with --create-item-*)',
    'create-item-title':
      '--create-item-title <text> Title for a new bot item created and linked with this worker (requires --create-item-done-means)',
    'create-item-done-means':
      '--create-item-done-means <text> Done-means for the new bot item (requires --create-item-title)',
    'create-item-done-means-file':
      '--create-item-done-means-file <path|-> Read --create-item-done-means from a file or stdin',
    'create-item-description':
      '--create-item-description <text> Optional markdown description for the new bot item',
    'create-item-description-file':
      '--create-item-description-file <path|-> Read --create-item-description from a file or stdin',
    'retry-of':
      '--retry-of <dispatch_id> Retry a failed Dispatch in its workspace unless --worktree or --terminal is set'
  },
  'orchestration run-show': {
    removed: '--removed              List the Tasks, Dispatches and workers removed from this Run',
    cursor: '--cursor <cursor>      Cursor printed by the previous page of removed work'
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
  snapshot: {
    interactive:
      '--interactive          Only interactive elements (buttons, inputs, links); no page text',
    compact: '--compact              Drop empty structural nodes',
    depth: '--depth <n>            Limit the tree to n levels',
    selector: '--selector <css>       Snapshot only the element matching this CSS selector',
    urls: '--urls                 Include link URLs',
    delta: '--delta                Return only what changed since the last --delta snapshot',
    full: '--full                 Return the whole tree and reset the --delta baseline'
  },
  screenshot: {
    'if-changed':
      '--if-changed           Skip saving when the page looks the same as the last capture',
    annotate: '--annotate             Label interactive elements; label [N] is ref @eN'
  },
  exec: {
    command: '--command <text>       agent-browser command and arguments, e.g. "get text @e3"'
  },
  wait: {
    selector: '--selector <sel>       Wait for an element by ref or CSS selector',
    timeout: '--timeout <ms>         How long to wait for the condition, or a plain pause',
    text: '--text <text>          Wait until this text appears on the page',
    url: '--url <pattern>        Wait until the page URL contains this text or matches a glob',
    load: '--load <state>         Wait for load or domcontentloaded (networkidle only on quiet pages)',
    fn: '--fn <js>              Wait until this JavaScript expression is truthy',
    state: '--state <state>        With --selector, wait for hidden or visible'
  },
  download: {
    selector: '--selector <ref>       Element ref or CSS selector of the download link',
    path: '--path <path>          File path to save the download to'
  },
  highlight: {
    selector: '--selector <ref|css>   Element ref or CSS selector to highlight'
  },
  'mouse click': {
    x: '--x <n>                Viewport CSS pixel x coordinate (matches getBoundingClientRect())',
    y: '--y <n>                Viewport CSS pixel y coordinate (matches getBoundingClientRect())',
    button: '--button <btn>         Mouse button: left (default), right, or middle'
  },
  'mouse move': {
    x: '--x <n>                Viewport CSS pixel x coordinate (matches getBoundingClientRect())',
    y: '--y <n>                Viewport CSS pixel y coordinate (matches getBoundingClientRect())'
  },
  'mouse down': {
    x: '--x <n>                Optional viewport CSS pixel x coordinate (requires --y)',
    y: '--y <n>                Optional viewport CSS pixel y coordinate (requires --x)',
    button: '--button <btn>         Mouse button: left (default), right, middle, back, or forward'
  },
  'mouse up': {
    x: '--x <n>                Optional viewport CSS pixel x coordinate (requires --y)',
    y: '--y <n>                Optional viewport CSS pixel y coordinate (requires --x)',
    button: '--button <btn>         Mouse button: left (default), right, middle, back, or forward'
  }
}

export function formatCommandScopedFlagHelp(command: string, flag: string): string | undefined {
  return COMMAND_SCOPED_FLAG_HELP[command]?.[flag]
}
