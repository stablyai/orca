import { useCallback, useEffect, useMemo, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { SwarmBoardSheet } from '@/components/native-chat/swarm/SwarmBoardSheet'
import { useSwarmBoardState } from '@/components/native-chat/swarm/use-swarm-board-state'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { useWorkspaceRuntimeEnvironmentId } from '@/lib/workspace/ownership/workspace-runtime-environment'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { SwarmTarget } from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { PtyTransport } from '../pty-transport/pty-transport-types'
import {
  closeTerminalSwarmBoard,
  toggleTerminalSwarmBoard,
  useTerminalSwarmBoardOpen
} from './terminal-swarm-board-state'

export function TerminalPaneSwarmOverlay({
  tabId,
  worktreeId,
  activePane,
  isActive,
  paneTransportsRef
}: {
  tabId: string
  worktreeId: string
  activePane: ManagedPane | null | undefined
  isActive: boolean
  paneTransportsRef: RefObject<Map<number, PtyTransport>>
}): React.JSX.Element | null {
  const paneKey = activePane ? makePaneKey(tabId, activePane.leafId) : null
  const entry = useAppStoreKey('agentStatusByPaneKey', (map) =>
    paneKey ? map.get(paneKey) : undefined
  )
  const ownerEnvironmentId = useWorkspaceRuntimeEnvironmentId(worktreeId)
  const runtimeTarget = useMemo(
    () => runtimeTargetForOwnerEnvironment(ownerEnvironmentId),
    [ownerEnvironmentId]
  )
  const isAntigravityTerminal = entry?.agentType === 'antigravity'
  const conversationId = entry?.providerSession?.id
  const target = useMemo<SwarmTarget | null>(
    () =>
      paneKey && isAntigravityTerminal
        ? {
            kind: 'terminal',
            paneKey,
            ...(conversationId ? { conversationId } : {})
          }
        : null,
    [paneKey, isAntigravityTerminal, conversationId]
  )
  const swarmState = useSwarmBoardState({
    target,
    enabled: Boolean(isActive && isAntigravityTerminal),
    runtimeTarget
  })
  const open = useTerminalSwarmBoardOpen(paneKey)

  useEffect(() => {
    if (!isActive || !activePane || !paneKey || !isAntigravityTerminal || !swarmState.hasSwarm) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (
        event.code !== 'KeyS' ||
        !event.altKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey
      ) {
        return
      }
      const activeElement = document.activeElement
      const focusedInsidePane =
        activeElement instanceof Node && activePane.container.contains(activeElement)
      if (!focusedInsidePane && !open) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      toggleTerminalSwarmBoard(paneKey)
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [isActive, activePane, paneKey, isAntigravityTerminal, swarmState.hasSwarm, open])

  const handleClose = useCallback(() => {
    if (!paneKey) {
      return
    }
    closeTerminalSwarmBoard(paneKey)
    activePane?.terminal.focus()
  }, [paneKey, activePane])

  const handleInsertMention = useCallback(
    (mentionText: string) => {
      if (!activePane || !paneKey) {
        return
      }
      const sanitized = mentionText.replace(/[\r\n]+/g, '')
      if (!sanitized) {
        return
      }
      const formatted = sanitized.endsWith(' ') ? sanitized : `${sanitized} `
      const transport = paneTransportsRef.current.get(activePane.id)
      transport?.sendInput(formatted, 'driving')
      closeTerminalSwarmBoard(paneKey)
      activePane.terminal.focus()
    },
    [activePane, paneKey, paneTransportsRef]
  )

  if (!activePane?.container || !target || !swarmState.hasSwarm || !open) {
    return null
  }

  return createPortal(
    <SwarmBoardSheet
      open={open}
      onClose={handleClose}
      target={target}
      state={swarmState}
      onInsertMention={handleInsertMention}
    />,
    activePane.container,
    `terminal-swarm-board-${activePane.id}`
  )
}
