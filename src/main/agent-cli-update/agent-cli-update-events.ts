import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'

const finishedListeners = new Set<(agent: AgentCliUpdateAgent, runId?: string) => void>()

export function notifyAgentCliUpdateFinished(agent: AgentCliUpdateAgent, runId?: string): void {
  // Every client re-checks, so none keeps an answer from before the update.
  for (const listener of finishedListeners) {
    try {
      listener(agent, runId)
    } catch (error) {
      console.warn(`[agent-cli-update] ${agent} finish not announced:`, error)
    }
  }
}

/** Calls `listener` with each agent whose update on this host finished, succeeded or not. */
export function onAgentCliUpdateFinished(
  listener: (agent: AgentCliUpdateAgent) => void
): () => void {
  const receive = (agent: AgentCliUpdateAgent) => listener(agent)
  finishedListeners.add(receive)
  return () => finishedListeners.delete(receive)
}

let stopAnnouncing = (): void => {}

/** Announces each finished update as a client event, so every client checks again; the latest runtime's emitter replaces the last. */
export function announceAgentCliUpdatesFinished(
  emit: (event: {
    type: 'agentCliUpdateFinished'
    agent: AgentCliUpdateAgent
    runId?: string
  }) => void
): void {
  stopAnnouncing()
  const announce = (agent: AgentCliUpdateAgent, runId?: string) =>
    emit({ type: 'agentCliUpdateFinished', agent, runId })
  finishedListeners.add(announce)
  stopAnnouncing = () => finishedListeners.delete(announce)
}
