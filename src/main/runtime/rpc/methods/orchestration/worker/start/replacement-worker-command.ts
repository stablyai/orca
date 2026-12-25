import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../../../../../shared/shell/launch/shell-argument-quoting'

/** Starts a new worker where a finished one ran; it never carries that worker's --terminal. */
export function replacementWorkerCommand(args: {
  workspaceId: string | null | undefined
  agent: string | undefined
  item?: string | number
}): string {
  const { workspaceId, agent, item } = args
  const workspace = workspaceId
    ? quotePosixDoubleQuotedUnlessPlain(`id:${workspaceId}`)
    : '<workspace>'
  const forItem = item === undefined ? '' : ` --item ${item}`
  return `orchestration worker-start${forItem} --worktree ${workspace} --agent ${isTuiAgent(agent) ? agent : '<agent>'} --spec "<task>"`
}
