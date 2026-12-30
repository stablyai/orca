import { recognizeAgentProcessFromCommandLine } from '#shared/agent-status/process/agent-process-recognition'
import {
  collectDescendantsFromIndex,
  getProcessTableIndex
} from '#shared/process-observation/tables/process-table-index'
import { getFreshShellForegroundSnapshot } from '#shared/process-observation/tables/process-table-snapshot-reader'
import { queryWindowsPaneProcessInventory } from './windows/process-rows'

/** The file Claude, agy and Codex hand their Ctrl+G editor, last in its arguments. */
const PROMPT_FILE =
  /[\\/](?:claude-prompt-[\da-f-]{36}\.md|[\w-]+-prompt-\d{4,}\.txt|editor[\\/]\.tmp\w{6}\.md)(?::\d+)*["'\s]*$/i

export function isPromptEditorCommand(command: string): boolean {
  return PROMPT_FILE.test(command) && recognizeAgentProcessFromCommandLine(command) === null
}

/** Whether an agent below `rootPid` waits for its prompt editor; a failed read is no evidence. */
export async function isPromptEditorOpen(rootPid: number): Promise<boolean> {
  try {
    const rows =
      process.platform === 'win32'
        ? ((await queryWindowsPaneProcessInventory(rootPid, { fresh: true }))?.candidates ?? [])
        : collectDescendantsFromIndex(
            getProcessTableIndex(await getFreshShellForegroundSnapshot()),
            rootPid
          )
    return rows.some((row) => isPromptEditorCommand(row.command))
  } catch {
    return false
  }
}
