import { randomUUID } from 'node:crypto'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'

// One remote startup pass per host process. Explicit answers supersede its Undo.
export type RemoteAgentHookInstall = { id: string; agents: ReadonlySet<AgentHookTarget> }

export type RemoteAgentHookInstallNoticeSource = {
  subscribe: (emit: (install: RemoteAgentHookInstall) => void) => () => void
}

export function createRemoteAgentHookInstallNoticeSource() {
  let pending = true
  let installed: RemoteAgentHookInstall | undefined
  const listeners = new Set<(install: RemoteAgentHookInstall) => void>()
  const source: RemoteAgentHookInstallNoticeSource = {
    subscribe(emit) {
      if (pending) {
        listeners.add(emit)
      } else if (installed && installed.agents.size > 0) {
        emit(installed)
      }
      return () => {
        listeners.delete(emit)
      }
    }
  }
  return {
    source,
    publish(install: RemoteAgentHookInstall | undefined) {
      installed = install
      pending = false
      try {
        if (install && install.agents.size > 0) {
          for (const emit of listeners) {
            emit(install)
          }
        }
      } finally {
        listeners.clear()
      }
    }
  }
}

let current: { id: string; agents: Set<AgentHookTarget> } | undefined

export function beginRemoteAgentHookInstallNotice(agents: AgentHookTarget[]) {
  const install = { id: randomUUID(), agents: new Set(agents) }
  current = install
  return (newlyInstalled: AgentHookTarget[]) => {
    for (const agent of install.agents) {
      if (!newlyInstalled.includes(agent)) {
        install.agents.delete(agent)
      }
    }
    return install
  }
}

/** Called inside the same queue that applies explicit consent decisions. */
export function supersedeRemoteAgentHookInstall(
  agent: AgentHookTarget,
  undoInstallId?: string
): boolean {
  if (undoInstallId !== undefined && current?.id !== undoInstallId) {
    return false
  }
  const wasAdded = current?.agents.delete(agent) === true
  return undoInstallId === undefined || wasAdded
}
