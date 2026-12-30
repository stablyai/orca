import { tokenizeCommandLine } from '#shared/agent-status/process/agent-command-line-entrypoint'
import { recognizeAgentProcessFromCommandLine } from '#shared/agent-status/process/agent-process-recognition'
import {
  collectDescendantsFromIndex,
  getProcessTableIndex
} from '#shared/process-observation/tables/process-table-index'
import { getFreshShellForegroundSnapshot } from '#shared/process-observation/tables/process-table-snapshot-reader'
import { readWindowsProcessTableFresh } from '../../windows/windows-process-table'

const EDITING_AGENTS = new Set(['claude', 'claude-agent-teams', 'codex', 'antigravity'])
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
          livingBelow(pid).some((child) => namesPromptFile(child.command)) &&
          EDITING_AGENTS.has(
            recognizeAgentProcessFromCommandLine(command, { ownsForegroundGroup: () => true })
              ?.agent ?? ''
          )
      )
  } catch {
    return false
  }
}
