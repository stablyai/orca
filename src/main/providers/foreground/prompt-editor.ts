import { tokenizeCommandLine } from '#shared/agent-status/process/agent-command-line-entrypoint'
import { recognizeAgentProcessFromCommandLine } from '#shared/agent-status/process/agent-process-recognition'
import {
  collectDescendantsFromIndex,
  getProcessTableIndex
} from '#shared/process-observation/tables/process-table-index'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import { getFreshShellForegroundSnapshot } from '#shared/process-observation/tables/process-table-snapshot-reader'
import { readPtyTerminalRows } from '../../pty/process-retirement/terminal-process-rows'
import { readWindowsProcessTableFresh } from '../../windows/windows-process-table'

const EDITING_AGENTS = new Set(['claude', 'claude-agent-teams', 'codex', 'antigravity'])
// Claude's memory and keybindings open in an editor too, and their file names say nothing.
const TERMINAL_EDITORS = new Set(
  'vi vim nvim editor nano pico emacs emacsclient hx helix micro kak joe'.split(' ')
)
// ps does not quote, so a path with spaces can start mid-folder.
const PROMPT_FILE =
  /^(?:[^\s=]*|(?:[a-z]:|~)?[\\/].*)[\\/](?:claude-prompt-[\da-f-]{36}\.md|editor[\\/]\.tmp\w{6}\.md|antigravity-prompt-\d+\.txt)(?::\d+)*$/i

export function namesPromptFile(command: string): boolean {
  const unwrapped = /\s\/c\s+"(.+)"\s*$/i.exec(command)?.[1] ?? command
  return tokenizeCommandLine(unwrapped).some((arg) => PROMPT_FILE.test(arg))
}

/** Whether Claude, Codex or Antigravity from `rootPid` down waits for the editor it opened for its prompt. */
export async function isPromptEditorOpen(rootPid: number): Promise<boolean> {
  try {
    const rows: readonly { pid: number; ppid: number; command: string; stat?: string }[] =
      process.platform === 'win32'
        ? await readWindowsProcessTableFresh()
        : await getFreshShellForegroundSnapshot()
    const index = getProcessTableIndex(rows)
    const livingBelow = (pid: number) =>
      collectDescendantsFromIndex(index, pid, (row) => row.stat?.includes('Z') === true)
    return [index.byPid.get(rootPid) ?? [], livingBelow(rootPid)]
      .flat()
      .some(
        ({ pid, command }) =>
          EDITING_AGENTS.has(
            recognizeAgentProcessFromCommandLine(command, { ownsForegroundGroup: () => true })
              ?.agent ?? ''
          ) && livingBelow(pid).some((child) => namesPromptFile(child.command))
      )
  } catch {
    return false
  }
}

/** Whether an agent gave the terminal it runs in to an editor, for its prompt or any other file.
 *  Reads only that terminal's processes. Agents run their commands outside it. */
export async function isAgentEditorInFront(tty: string, foregroundPgid: number): Promise<boolean> {
  const rows = (await readPtyTerminalRows(tty, foregroundPgid)) ?? []
  const index = getProcessTableIndex(rows)
  const inFront = ({ pgid, stat }: ProcessTableRow) => pgid === foregroundPgid && !/[TZ]/.test(stat)
  return rows.some(
    (row) =>
      recognizeAgentProcessFromCommandLine(row.command, {
        ownsForegroundGroup: () => inFront(row)
      }) &&
      collectDescendantsFromIndex(index, row.pid).some(
        // MCP servers are in front too, so only the command tells.
        (child) =>
          inFront(child) && (isTerminalEditor(child.command) || namesPromptFile(child.command))
      )
  )
}

/** Not an MCP server that has an editor's name (`micro mcp serve`) or is one without a screen. */
function isTerminalEditor(command: string): boolean {
  const [program = '', ...args] = tokenizeCommandLine(command)
  // `vim.basic`, macOS `Emacs`
  const name = program.split('/').pop()?.split('.')[0].toLowerCase() ?? ''
  return (
    TERMINAL_EDITORS.has(name) &&
    args.some((arg) => /^[/~]/.test(arg)) &&
    !args.some((arg) => /^--?(?:headless|batch)$/.test(arg))
  )
}
