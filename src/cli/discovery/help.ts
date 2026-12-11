import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import type { CommandSpec } from './command-spec'
import {
  findCommandSpec,
  isCommandGroup,
  matches,
  supportsBrowserPageFlag
} from '../arguments/args'
import { unknownCommandData } from './command-suggestion'
import { formatCommandScopedFlagHelp } from './command-scoped-flag-help'
import { FLAG_HELP_TEXT } from './flag-help-text'
import { ROOT_HELP_TEXT_PRIMARY } from './root-help-text-primary'
import { ROOT_HELP_TEXT_SECONDARY } from './root-help-text-secondary'

const ROOT_HELP_TEXT = [ROOT_HELP_TEXT_PRIMARY, ROOT_HELP_TEXT_SECONDARY].join('\n')
// Command lines only: leaves `name:orca`, paths, `orca://`, `orca-ide` and quoted `orca` names intact.
const CLI_COMMAND_WORD = /(^|[\s`(])orca(?=\s|$)/gm

export function printHelp(specs: CommandSpec[], commandPath: string[] = []): void {
  console.log(formatHelp(specs, commandPath))
}

function formatHelp(specs: CommandSpec[], commandPath: string[]): string {
  const exactSpec = findCommandSpec(specs, commandPath)
  if (exactSpec) {
    return withInvokedCliCommand(formatCommandHelp(exactSpec))
  }

  if (isCommandGroup(specs, commandPath)) {
    return withInvokedCliCommand(formatGroupHelp(specs, commandPath))
  }

  if (commandPath.length > 0) {
    const { nextSteps } = unknownCommandData(specs, commandPath)
    const recovery = nextSteps.map((step) => `Next step: ${step}`).join('\n')
    return `Unknown command: ${commandPath.join(' ')}${recovery ? `\n${recovery}` : ''}\n\n${withInvokedCliCommand(ROOT_HELP_TEXT)}`
  }

  return withInvokedCliCommand(ROOT_HELP_TEXT)
}

function withInvokedCliCommand(text: string): string {
  const command = resolveInvokedCliCommand()
  return command === 'orca'
    ? text
    : text.replace(CLI_COMMAND_WORD, (_match, prefix: string) => `${prefix}${command}`)
}

export function formatCommandHelp(spec: CommandSpec): string {
  const lines = [`orca ${spec.path.join(' ')}`, '', `Usage: ${spec.usage}`, '', spec.summary]
  const displayedFlags =
    spec.argumentMode === 'passthrough'
      ? []
      : supportsBrowserPageFlag(spec)
        ? [...spec.allowedFlags, 'page']
        : spec.allowedFlags

  if (displayedFlags.length > 0) {
    lines.push('', 'Options:')
    for (const flag of displayedFlags) {
      lines.push(`  ${formatCommandFlagHelp(flag, spec.path)}`)
    }
  }

  if (spec.notes && spec.notes.length > 0) {
    lines.push('', 'Notes:')
    for (const note of spec.notes) {
      lines.push(`  ${note}`)
    }
  }

  if (spec.examples && spec.examples.length > 0) {
    lines.push('', 'Examples:')
    for (const example of spec.examples) {
      lines.push(`  $ ${example}`)
    }
  }

  return lines.join('\n')
}

export function formatGroupHelp(specs: CommandSpec[], groupPath: string[]): string {
  const group = groupPath.join(' ')
  const lines = [`orca ${group}`, '', `Usage: orca ${group} <command> [options]`, '', 'Commands:']
  const members = specs.filter(
    (spec) =>
      spec.path.length > groupPath.length &&
      matches(spec.path.slice(0, groupPath.length), groupPath)
  )
  const visible = members.filter((spec) => spec.hidden !== true)
  // A group of only hidden commands was typed by name, so it lists them.
  for (const spec of visible.length > 0 ? visible : members) {
    lines.push(`  ${spec.path.slice(groupPath.length).join(' ').padEnd(18)} ${spec.summary}`)
  }
  lines.push('', `Run \`orca ${group} <command> --help\` for command-specific usage.`)
  return lines.join('\n')
}

function formatCommandFlagHelp(flag: string, commandPath: string[]): string {
  const command = commandPath.join(' ')
  const scopedHelp = formatCommandScopedFlagHelp(command, flag)
  if (scopedHelp) {
    return scopedHelp
  }
  if (command === 'terminal close' && flag === 'tab') {
    return '--tab                  Close the whole tab and wait for durable persistence'
  }
  if (command === 'terminal set-pane-title' && flag === 'title') {
    return '--title <text>         Custom title for one pane (pass "" to reset)'
  }
  if (command === 'linear issue' && flag === 'id') {
    return '--id <id>             Linear issue key, id, or URL'
  }
  if ((command === 'linear comment edit' || command === 'linear comment delete') && flag === 'id') {
    return '--id <commentId>      Linear comment id (a UUID)'
  }
  if (command === 'linear issue' && flag === 'workspace') {
    return '--workspace <id>      Connected Linear workspace id'
  }
  if (command === 'linear search' && flag === 'query') {
    return '--query <text>        Text to search across Linear issues'
  }
  if (command === 'linear search' && flag === 'workspace') {
    return '--workspace <id|all>  Connected Linear workspace id, or all'
  }
  if (command === 'linear list-issues' && flag === 'cursor') {
    return '--cursor <cursor>      Opaque cursor from a previous list-issues page; issued cursors bind the workspace, raw Linear cursors need --workspace'
  }
  if (command === 'linear list-issues' && flag === 'priority') {
    return '--priority <0-4>       0=none, 1=urgent, 2=high, 3=medium, 4=low'
  }
  if (command === 'linear list-issues' && flag === 'limit') {
    return '--limit <n>            Max issues to return; omit to return every match'
  }
  if (command === 'artifacts list' && flag === 'cursor') {
    return '--cursor <cursor>      Opaque cursor returned by a previous artifacts page'
  }
  if (command === 'orchestration worker-read' && flag === 'cursor') {
    return '--cursor <cursor>      Opaque cursor returned by a previous worker-read page'
  }
  if (command === 'orchestration worker-list' && flag === 'cursor') {
    return '--cursor <cursor>      Opaque page cursor copied from nextCursor'
  }
  if (command === 'orchestration worker-list' && flag === 'terminal-state') {
    return '--terminal-state <state> Terminal accounting filter: active, reclaimable, retained, release_pending, release_unknown, or released'
  }
  if (command.startsWith('orchestration ') && flag === 'full') {
    return '--full                 Print the full record Orca returned instead of the concise view'
  }
  if (command.startsWith('orchestration ') && flag === 'from') {
    return '--from <handle>        Caller handle (optional; defaults to the current chat session or ORCA_TERMINAL_HANDLE)'
  }
  if (command === 'skills get' && flag === 'full') {
    return '--full                 Print the full guide with bundled references'
  }
  if (command === 'orchestration worker-list' && flag === 'include-remote') {
    return '--include-remote      Include connected-server worker observations'
  }
  if (command.startsWith('linear view ') && flag === 'id') {
    return '--id <id|url>         Linear custom view UUID, slug, or URL'
  }
  if (command === 'linear view list' && flag === 'model') {
    return '--model <type>        View type: issue, project, or all (default)'
  }
  if (command === 'linear view show' && flag === 'model') {
    return '--model <type>        View type: issue or project; omit to detect it'
  }
  if (command === 'linear view issues' && flag === 'limit') {
    return '--limit <n>            Max issues to return (default and cap 216)'
  }
  if (command.startsWith('linear view ') && flag === 'limit') {
    return '--limit <n>            Max rows to return (default and cap 50)'
  }
  if (command === 'linear view list' && flag === 'workspace') {
    return '--workspace <id|all>  Connected Linear workspace id, or all'
  }
  if (command === 'linear list-issues' && flag === 'workspace') {
    return '--workspace <id|all>  Connected Linear workspace id, or all'
  }
  if (command.startsWith('linear ') && flag === 'workspace') {
    return '--workspace <id>      Connected Linear workspace id'
  }
  if (command.startsWith('linear ') && flag === 'body') {
    return '--body <text>         Linear comment or issue body'
  }
  if (command.startsWith('linear ') && flag === 'body-file') {
    return '--body-file <path|->  Read Linear body from a file or stdin'
  }
  if (command.startsWith('linear ') && flag === 'write-id') {
    return '--write-id <uuid>     Retry id from linear_write_unconfirmed'
  }
  if (command.startsWith('linear ') && flag === 'to') {
    return '--to <state>          Exact Linear workflow state name'
  }
  if (command === 'linear comment add' && flag === 'reply-to') {
    return '--reply-to <id>       Comment id to reply to'
  }
  if (command === 'linear attach' && flag === 'url') {
    return '--url <url>           Absolute http(s) link to attach'
  }
  if (command === 'linear attach' && flag === 'title') {
    return '--title <text>        Attachment title'
  }
  if (command === 'linear create' && flag === 'title') {
    return '--title <text>        New Linear issue title'
  }
  if (command === 'linear create' && flag === 'team') {
    return '--team <key>          Linear team key'
  }
  if (command === 'linear create' && flag === 'parent') {
    return '--parent <id>         Parent Linear issue key, id, or URL'
  }
  if (command === 'linear create' && flag === 'parent-current') {
    return '--parent-current      Use the current linked issue as parent'
  }
  if (command === 'linear project create' && flag === 'name') {
    return '--name <text>         New Linear project name'
  }
  if (command === 'linear project create' && flag === 'team') {
    return '--team <key|id>       Linear team key or id; repeat for several'
  }
  if (command === 'linear project create' && flag === 'description') {
    return '--description <text>  One-line project summary'
  }
  if (command === 'linear project create' && flag === 'start-date') {
    return '--start-date <yyyy-mm-dd> Planned start date'
  }
  if (command === 'linear project create' && flag === 'target-date') {
    return '--target-date <yyyy-mm-dd> Target completion date'
  }
  if (command === 'worktree create' && flag === 'parent-worktree') {
    return '--parent-worktree <selector> Parent selector such as identity:<identity>, active/current, id:<repo-id>::<path>, branch:<branch>, issue:<number>, path:<path>, folder:<id>, or worktree:<worktreeId>'
  }
  if (command === 'orchestration task-create' && flag === 'task-title') {
    return '--task-title <text>  Concise title for the orchestration task'
  }
  if (command === 'orchestration task-create' && flag === 'display-name') {
    return '--display-name <text> UI label shown for dispatched worker rows'
  }
  if (command === 'account add' && flag === 'agent') {
    return '--agent <id>           Account provider: claude, codex, opencode, or devin (default claude)'
  }
  if (command === 'agent models' && flag === 'agent') {
    return '--agent <id>           Agent ID from orca agent installed'
  }
  if (command.startsWith('account ') && flag === 'agent') {
    return '--agent <id>           Account provider: claude, codex, opencode, devin, or antigravity'
  }
  if (command === 'chat rename' && flag === 'session') {
    return '--session <id>        Chat session id (defaults to the chat this runs in)'
  }
  if (command === 'chat rename' && flag === 'name') {
    return '--name <text>         New name for the chat'
  }
  if (flag === 'key' && command === 'computer hotkey') {
    return '--key <key-combo>      Modifier chord with one key, e.g. CmdOrCtrl+A'
  }
  if (flag === 'key' && command === 'computer press-key') {
    return '--key <key>            Single key, e.g. Return, Escape, Tab, Left, or PageUp'
  }
  return formatFlagHelp(flag)
}

export function formatFlagHelp(flag: string): string {
  return FLAG_HELP_TEXT[flag] ?? `--${flag}`
}
