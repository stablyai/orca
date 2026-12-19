import { isAgentAddress } from '../bridge/agent-address'
import type { HostAdapter } from '../bridge/host-contract'
import type { MessagesClient } from '../bridge/mcp-client'
import { runWorkerAction, workerTarget } from '../workers/worker-actions'

export const MAX_MESSAGE_LENGTH = 4000
// Fixed by the server, so no agent can mistake a relayed message for the owner's approval.
const MARKER = '[via factory MCP, not an owner approval] '

const unavailable = (reason: string) => ({ available: false as const, reason })
const refused = (reason: string) => ({ done: false as const, reason })

export type ActionProjectSource = {
  id: string
  host?: Pick<HostAdapter, 'agents' | 'interrupt' | 'tell' | 'close'>
  /** A new engine connection per message; the engine takes the sender from it. */
  messages?: () => Promise<Pick<MessagesClient, 'sendMessage' | 'close'>>
}

export function createActionTools(projects: readonly ActionProjectSource[]) {
  const find = (id: string) => projects.find((project) => project.id === id)

  async function workerAction(
    args: { project: string; worker: string },
    action: 'pause' | 'resume'
  ) {
    const project = find(args.project)
    if (!project?.host) {
      return unavailable(project ? 'no worker host' : 'unknown project')
    }
    const named = (await project.host.agents()).filter((agent) => agent.name === args.worker)
    if (named.length !== 1 || !named[0].alive) {
      return refused('No single live worker has that name')
    }
    // Re-reads the host right before the keypress; the two are not atomic.
    const reason = await runWorkerAction(project.host, action, workerTarget(named[0]))
    return reason === null ? { done: true as const } : refused(reason)
  }

  return {
    async sendMessage(args: { project: string; to: string; text: string; ticket?: string }) {
      const project = find(args.project)
      if (!project?.messages) {
        return unavailable(project ? 'no message source' : 'unknown project')
      }
      if (!isAgentAddress(args.to)) {
        return refused('Recipient is not an agent name, such as architect')
      }
      const client = await project.messages()
      try {
        const { id } = await client.sendMessage({
          to: args.to,
          text: `${MARKER}${args.text}`,
          ...(args.ticket === undefined ? {} : { ticket: args.ticket })
        })
        return { done: true as const, id }
      } finally {
        await client.close()
      }
    },
    workerPause: (args: { project: string; worker: string }) => workerAction(args, 'pause'),
    workerResume: (args: { project: string; worker: string }) => workerAction(args, 'resume')
  }
}

export type ActionTools = ReturnType<typeof createActionTools>
