import type { IpcMainEvent } from 'electron'
import { isStablePaneId } from '../../../shared/workspace-layout/stable-pane-id'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { isValidPaneKey } from '../../agent-hooks/server/server-status-identity'
import { clearMigrationUnsupportedPtysForPaneKey } from '../../agent-hooks/observations/migration-unsupported-pty-state'

const MAX_PTY_ID_LENGTH = 512

export type AgentStatusNotifyListener = (event: IpcMainEvent, ...args: any[]) => void

export type AgentStatusNotifyRegistrar = {
  on(channel: string, listener: AgentStatusNotifyListener): void
  removeListener?(channel: string, listener: AgentStatusNotifyListener): void
  removeAllListeners?(channel: string): void
}

export type AgentPaneAuthorityOwnership = {
  ownsPty: (paneKey: string, ptyId: string) => boolean
}

export function registerAgentPaneAuthorityIpcHandlers(
  ownership: AgentPaneAuthorityOwnership,
  ipc: AgentStatusNotifyRegistrar
): void {
  ipc.removeAllListeners?.('agentStatus:retirePaneAuthority')
  ipc.removeAllListeners?.('agentStatus:restorePaneAuthority')
  ipc.removeAllListeners?.('agentStatus:transferPaneAuthority')
  ipc.on('agentStatus:restorePaneAuthority', (_event, paneKey: unknown) => {
    if (typeof paneKey !== 'string' || !isValidPaneKey(paneKey)) {
      return
    }
    try {
      agentHookServer.restorePaneAuthority(paneKey)
    } catch (err) {
      console.warn('[agent-hooks] restorePaneAuthority failed:', err)
    }
  })
  ipc.on('agentStatus:retirePaneAuthority', (_event, paneKey: unknown, retirementId: unknown) => {
    if (typeof paneKey !== 'string' || !isValidPaneKey(paneKey)) {
      return
    }
    try {
      if (
        retirementId !== undefined &&
        (typeof retirementId !== 'string' || !isStablePaneId(retirementId))
      ) {
        return
      }
      agentHookServer.retirePaneAuthority(paneKey, retirementId)
      clearMigrationUnsupportedPtysForPaneKey(paneKey)
    } catch (err) {
      console.warn('[agent-hooks] retirePaneAuthority failed:', err)
    }
  })
  ipc.on('agentStatus:transferPaneAuthority', (_event, value: unknown) => {
    if (!value || typeof value !== 'object') {
      return
    }
    const args = value as Record<string, unknown>
    const ptyId = typeof args.ptyId === 'string' ? args.ptyId : undefined
    if (
      typeof args.fromPaneKey !== 'string' ||
      typeof args.toPaneKey !== 'string' ||
      !isValidPaneKey(args.fromPaneKey) ||
      !isValidPaneKey(args.toPaneKey) ||
      args.fromPaneKey === args.toPaneKey ||
      (args.ptyId !== undefined &&
        (typeof args.ptyId !== 'string' ||
          args.ptyId.length > MAX_PTY_ID_LENGTH ||
          args.ptyId.trim() !== args.ptyId ||
          args.ptyId.length === 0)) ||
      !agentHookServer.canTransferPaneAuthority(args.fromPaneKey, ptyId, ownership.ownsPty)
    ) {
      return
    }
    try {
      agentHookServer.transferPaneAuthority(args.fromPaneKey, args.toPaneKey, ptyId)
    } catch (err) {
      console.warn('[agent-hooks] transferPaneAuthority failed:', err)
    }
  })
}
