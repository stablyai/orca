import { tokenizeCommandLine } from '#shared/agent-status/process/agent-command-line-entrypoint'
import { recognizeAgentProcessFromCommandLine } from '#shared/agent-status/process/agent-process-recognition'
import {
  collectDescendantsFromIndex,
  getProcessTableIndex
} from '#shared/process-observation/tables/process-table-index'
import { getFreshShellForegroundSnapshot } from '#shared/process-observation/tables/process-table-snapshot-reader'
import { queryWindowsPaneProcessInventory } from './windows/process-rows'

const EDITING_AGENTS = new Set(['claude', 'claude-agent-teams', 'codex', 'antigravity'])
// ps does not quote, so a path with spaces can start mid-folder.
const PROMPT_FILE =
  /^(?:[^\s=]*|(?:[a-z]:|~)?[\\/].*)[\\/](?:claude-prompt-[\da-f-]{36}\.md|editor[\\/]\.tmp\w{6}\.md|[\w-]+-prompt-\d{5,10}\.txt)(?::\d+)*$/i

export function namesPromptFile(command: string): boolean {
  const unwrapped = /\s\/c\s+"(.+)"\s*$/i.exec(command)?.[1] ?? command
  return tokenizeCommandLine(unwrapped).some((arg) => PROMPT_FILE.test(arg))
}

/** Whether Claude, Codex or Antigravity below `rootPid` waits for the editor it opened for its prompt. */
export async function isPromptEditorOpen(rootPid: number): Promise<boolean> {
  try {
    const rows: readonly { pid: number; ppid: number; command: string; stat?: string }[] =
      process.platform === 'win32'
        ? ((await queryWindowsPaneProcessInventory(rootPid, { fresh: true }))?.candidates ?? [])
        : await getFreshShellForegroundSnapshot()
    const index = getProcessTableIndex(rows)
    const livingBelow = (pid: number) =>
      collectDescendantsFromIndex(index, pid, (row) => row.stat?.includes('Z') === true)
    return livingBelow(rootPid).some(
      ({ pid, command }) =>
        EDITING_AGENTS.has(recognizeAgentProcessFromCommandLine(command)?.agent ?? '') &&
        livingBelow(pid).some((child) => namesPromptFile(child.command))
    )
  } catch {
    return false
  }
}
