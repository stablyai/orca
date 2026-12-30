import { tokenizeCommandLine } from '#shared/agent-status/process/agent-command-line-entrypoint'
import { recognizeAgentProcessFromCommandLine } from '#shared/agent-status/process/agent-process-recognition'
import {
  collectDescendantsFromIndex,
  getProcessTableIndex
} from '#shared/process-observation/tables/process-table-index'
import { getShellForegroundSnapshotAfter } from '#shared/process-observation/tables/process-table-snapshot-reader'
import { queryWindowsPaneProcessInventory } from './windows/process-rows'

type PromptEditorAgent = 'claude' | 'codex' | 'antigravity'

const PROMPT_FILES: Record<PromptEditorAgent, RegExp> = {
  claude: /^(?:[\\/]|[a-z]:[\\/]|~[\\/])(?:.*[\\/])?claude-prompt-[\da-f-]{36}\.md(?::\d+)*$/i,
  codex: /^(?:(?:[\\/]|[a-z]:[\\/]|~[\\/])(?:.*[\\/])?)?editor[\\/]\.tmp\w{6}\.md(?::\d+)*$/i,
  antigravity: /^(?:[\\/]|[a-z]:[\\/]|~[\\/])(?:.*[\\/])?[\w-]+-prompt-\d{4,}\.txt(?::\d+)*$/i
}
const ALL_PROMPT_FILES = Object.values(PROMPT_FILES)
const isZombie = (row: { stat?: string }) => row.stat?.includes('Z') === true

function promptEditorAgentOf(command: string): PromptEditorAgent | null {
  const agent = recognizeAgentProcessFromCommandLine(command)?.agent
  if (agent === 'claude' || agent === 'claude-agent-teams') {
    return 'claude'
  }
  return agent === 'codex' || agent === 'antigravity' ? agent : null
}

export function isPromptEditorCommand(command: string, agent?: PromptEditorAgent): boolean {
  if (recognizeAgentProcessFromCommandLine(command) !== null) {
    return false
  }
  const unwrapped = /(?:^|\s)\/c\s+"([\s\S]+)"\s*$/i.exec(command)?.[1] ?? command
  const patterns = agent ? [PROMPT_FILES[agent]] : ALL_PROMPT_FILES
  return tokenizeCommandLine(unwrapped)
    .slice(1)
    .some((arg) => patterns.some((p) => p.test(arg)))
}

/** Whether a living descendant of Claude, Codex or Antigravity below `rootPid` waits for its prompt editor. */
export async function isPromptEditorOpen(rootPid: number, afterMs?: number): Promise<boolean> {
  try {
    const win = process.platform === 'win32'
    const rows: readonly { pid: number; ppid: number; command: string; stat?: string }[] = win
      ? ((await queryWindowsPaneProcessInventory(rootPid, { fresh: true, afterMs }))?.candidates ??
        [])
      : await getShellForegroundSnapshotAfter(afterMs)
    const index = getProcessTableIndex(rows)
    const tree = win ? rows : collectDescendantsFromIndex(index, rootPid, isZombie)
    return tree.some((row) => {
      const agent = promptEditorAgentOf(row.command)
      return (
        agent !== null &&
        collectDescendantsFromIndex(index, row.pid, isZombie).some((child) =>
          isPromptEditorCommand(child.command, agent)
        )
      )
    })
  } catch {
    return false
  }
}
