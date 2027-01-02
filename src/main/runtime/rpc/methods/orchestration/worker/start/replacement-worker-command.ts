import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { quotePosixDoubleQuotedUnlessPlain } from '#shared/shell/launch/shell-argument-quoting'
import { customAcpLaunchSpecFor } from '../../../../../../acp/launch/custom-acp-launch-registry'

/** Starts a new worker where a finished one ran; it never carries that worker's --terminal. */
export function replacementWorkerCommand(args: {
  workspaceId: string | null | undefined
  agent: string | null | undefined
  item?: string | number
}): string {
  const { workspaceId, agent, item } = args
  const workspace = workspaceId
    ? quotePosixDoubleQuotedUnlessPlain(`id:${workspaceId}`)
    : '<workspace>'
  const forItem = item === undefined ? '' : ` --item ${item}`
  const startable = agent && (isTuiAgent(agent) || customAcpLaunchSpecFor(agent))
  return `orchestration worker-start${forItem} --worktree ${workspace} --agent ${startable ? agent : '<agent>'} --spec "<task>"`
}
