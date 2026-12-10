import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_CREATE_SIDE_PANEL_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { useSidePanelToggleShortcut } from './native-chat-side-panel-shortcut'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { isStructuredAgentId } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { structuredAgentSessionCreateParams } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import type {
  AgentSessionAttachResult,
  AgentSessionMutationResult
} from '../../../../../shared/agent-session/agent-session-wire'
import { formatNativeChatQuote } from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatComposerHandle } from '../composer/native-chat-composer-types'
import {
  computeSidePanelSyncStatus,
  readSidePanelEntry,
  updateSidePanelEntry,
  useSidePanelEntry,
  type SidePanelParentCursorSnapshot,
  type SidePanelSyncStatus
} from './native-chat-side-panel-state'

export type NativeChatSidePanelController = {
  available: boolean
  open: boolean
  sideSessionId: string | null
  creating: boolean
  error: string | null
  syncStatus: SidePanelSyncStatus
  parentWorking: boolean
  pendingQuote: string | null
  sideComposerRef: RefObject<NativeChatComposerHandle | null>
  toggle: () => void
  openPanel: () => void
  close: () => void
  reset: () => void
  retryCreate: () => void
  quoteToSidePanel: (text: string) => void
  consumePendingQuote: () => string | null
  markSynced: () => void
}

function createSideSessionId(): string {
  return createNonSecureContextUuid()
}

export function useStructuredSessionSidePanel(args: {
  pane: {
    sessionId: string
    target: RuntimeClientTarget
    agent: AgentType
    isVisible: boolean
    isFocusedGroup: boolean
  }
  worktreeId: string | null
  controller: {
    epoch: string | null
    journalItems: readonly AgentJournalRenderItem[]
    settledTurns: { size: number }
    isWorking: boolean
  }
  focusMainComposer: () => void
}): NativeChatSidePanelController {
  return useNativeChatSidePanel({
    parentSessionId: args.pane.sessionId,
    target: args.pane.target,
    worktreeId: args.worktreeId,
    agent: args.pane.agent,
    epoch: args.controller.epoch,
    journalItems: args.controller.journalItems,
    settledTurnsCount: args.controller.settledTurns.size,
    parentWorking: args.controller.isWorking,
    active: args.pane.isVisible && args.pane.isFocusedGroup,
    focusMainComposer: args.focusMainComposer
  })
}

export function useNativeChatSidePanel(args: {
  parentSessionId: string
  target: RuntimeClientTarget
  worktreeId: string | null
  agent: AgentType
  epoch: string | null
  journalItems: readonly AgentJournalRenderItem[]
  settledTurnsCount: number
  parentWorking: boolean
  active: boolean
  focusMainComposer: () => void
}): NativeChatSidePanelController {
  const {
    parentSessionId,
    target,
    worktreeId,
    agent,
    epoch,
    journalItems,
    settledTurnsCount,
    parentWorking,
    active,
    focusMainComposer
  } = args
  const parentCursor = useMemo<SidePanelParentCursorSnapshot>(() => {
    let sequence = 0
    for (const item of journalItems) {
      if (item.sequence > sequence) {
        sequence = item.sequence
      }
    }
    return { epoch, sequence, turns: settledTurnsCount }
  }, [epoch, journalItems, settledTurnsCount])
  const t = useTranslate()
  const hostSupportsSidePanel =
    useStructuredAgentSessionHostCapabilityState(
      target.kind === 'local' ? null : target,
      AGENT_SESSION_CREATE_SIDE_PANEL_RUNTIME_CAPABILITY
    ) === 'supported'
  const available =
    worktreeId !== null &&
    isStructuredAgentId(agent) &&
    (target.kind === 'local' || hostSupportsSidePanel)

  const entry = useSidePanelEntry(parentSessionId)
  const sideComposerRef = useRef<NativeChatComposerHandle | null>(null)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const createFlightRef = useRef<string | null>(null)
  const parentCursorRef = useRef(parentCursor)
  parentCursorRef.current = parentCursor

  const ensureSideSession = useCallback(async () => {
    if (!available || !worktreeId || !isStructuredAgentId(agent)) {
      return
    }
    if (readSidePanelEntry(parentSessionId).sideSessionId !== null) {
      return
    }
    if (createFlightRef.current === parentSessionId) {
      return
    }
    createFlightRef.current = parentSessionId
    setCreating(true)
    setError(null)
    const sideSessionId = createSideSessionId()
    try {
      const params = structuredAgentSessionCreateParams({
        sessionId: sideSessionId,
        worktree: worktreeId,
        agent,
        sidePanelOf: { parentSessionId },
        randomUuid: createNonSecureContextUuid
      })
      const result = await callStructuredAgentSession<
        AgentSessionMutationResult<AgentSessionAttachResult>
      >(target, 'agentSession.create', params)
      if (!result.ok) {
        setError(
          result.refusal.message ||
            t('components.native-chat.sidePanel.createFailed', 'Could not open side chat.')
        )
        return
      }
      updateSidePanelEntry(parentSessionId, (current) => ({
        ...current,
        sideSessionId: result.value.sessionId
      }))
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('components.native-chat.sidePanel.createFailed', 'Could not open side chat.')
      )
    } finally {
      if (createFlightRef.current === parentSessionId) {
        createFlightRef.current = null
      }
      setCreating(false)
    }
  }, [agent, available, parentSessionId, t, target, worktreeId])

  useEffect(() => {
    if (entry.open && entry.sideSessionId === null && available) {
      void ensureSideSession()
    }
  }, [available, ensureSideSession, entry.open, entry.sideSessionId])

  const openPanel = useCallback(() => {
    if (!available) {
      return
    }
    updateSidePanelEntry(parentSessionId, (current) => ({ ...current, open: true }))
  }, [available, parentSessionId])

  const close = useCallback(() => {
    updateSidePanelEntry(parentSessionId, (current) => ({ ...current, open: false }))
    focusMainComposer()
  }, [focusMainComposer, parentSessionId])

  const toggle = useCallback(() => {
    if (!available) {
      return
    }
    const wasOpen = readSidePanelEntry(parentSessionId).open
    updateSidePanelEntry(parentSessionId, (current) => ({ ...current, open: !current.open }))
    if (wasOpen) {
      focusMainComposer()
    }
  }, [available, focusMainComposer, parentSessionId])

  useSidePanelToggleShortcut(active, available, toggle)

  const reset = useCallback(() => {
    if (!available) {
      return
    }
    const previousSideSessionId = readSidePanelEntry(parentSessionId).sideSessionId
    setError(null)
    updateSidePanelEntry(parentSessionId, (current) => ({
      ...current,
      open: true,
      sideSessionId: null,
      syncedParent: null
    }))
    if (previousSideSessionId) {
      void callStructuredAgentSession(target, 'agentSession.close', {
        sessionId: previousSideSessionId
      }).catch(() => {})
    } else {
      void ensureSideSession()
    }
  }, [available, ensureSideSession, parentSessionId, target])

  const retryCreate = useCallback(() => {
    setError(null)
    void ensureSideSession()
  }, [ensureSideSession])
  const quoteToSidePanel = useCallback(
    (text: string) => {
      if (!available) {
        return
      }
      const formatted = formatNativeChatQuote(text)
      const current = readSidePanelEntry(parentSessionId)
      if (current.open && current.sideSessionId && sideComposerRef.current?.acceptsText()) {
        sideComposerRef.current.appendText(formatted)
        return
      }
      updateSidePanelEntry(parentSessionId, (prev) => ({
        ...prev,
        open: true,
        pendingQuote: prev.pendingQuote ? `${prev.pendingQuote}${formatted}` : formatted
      }))
    },
    [available, parentSessionId]
  )

  const consumePendingQuote = useCallback((): string | null => {
    const taken = readSidePanelEntry(parentSessionId).pendingQuote
    if (taken !== null) {
      updateSidePanelEntry(parentSessionId, (cur) => ({ ...cur, pendingQuote: null }))
    }
    return taken
  }, [parentSessionId])
  const markSynced = useCallback(() => {
    const snapshot = { ...parentCursorRef.current }
    updateSidePanelEntry(parentSessionId, (current) => ({
      ...current,
      syncedParent: snapshot
    }))
  }, [parentSessionId])

  const syncStatus = useMemo(
    () => computeSidePanelSyncStatus(parentCursor, entry.syncedParent),
    [entry.syncedParent, parentCursor]
  )

  return {
    available,
    open: available && entry.open,
    sideSessionId: entry.sideSessionId,
    creating,
    error,
    syncStatus,
    parentWorking,
    pendingQuote: entry.pendingQuote,
    sideComposerRef,
    toggle,
    openPanel,
    close,
    reset,
    retryCreate,
    quoteToSidePanel,
    consumePendingQuote,
    markSynced
  }
}
