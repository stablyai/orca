// Mobile Native Chat Swarm Board sheet state, /swarm board interception, and @mention insertion.

import { useCallback, useMemo, useState } from 'react'
import { isStructuredAgentSessionSwarmBoardCommand } from '../../../../../../src/shared/agent-session/view/structured-agent-session-composer'
import type { SwarmTarget } from '../../../../../../src/shared/antigravity-swarm/antigravity-swarm-types'
import { MobileSwarmBoardSheet } from '../../swarm/MobileSwarmBoardSheet'
import { MobileSwarmStatusStrip } from '../../swarm/MobileSwarmStatusStrip'
import { useMobileSwarmBoard } from '../../swarm/use-mobile-swarm-board'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  editMobileNativeChatDraft,
  setMobileNativeChatDraftText
} from '../drafts/mobile-native-chat-draft-store'

export type MobileSwarmBoardTab = 'overview' | 'board' | 'members' | 'graph'

type MobileSwarmSelection = {
  sessionId: string
  initialTab?: MobileSwarmBoardTab
  initialMemberName?: string | null
}

export function useMobileNativeChatSwarmSheet(args: {
  sessionId?: string | null
  hostId?: string | null
  rpcClient?: RpcClient | null
  agent?: string | null
  structuredActivityUi?: boolean
  draftKey?: string | null
  onComposerTextChange?: (text: string) => void
}) {
  const {
    sessionId = null,
    hostId = null,
    rpcClient = null,
    agent,
    structuredActivityUi = false,
    draftKey,
    onComposerTextChange
  } = args
  const isAntigravity = structuredActivityUi && agent === 'antigravity'
  const target = useMemo<SwarmTarget | null>(
    () => (sessionId ? { kind: 'session', sessionId } : null),
    [sessionId]
  )
  const state = useMobileSwarmBoard({
    target,
    enabled: isAntigravity,
    hostId,
    ...(rpcClient ? { client: rpcClient } : {})
  })
  const [selection, setSelection] = useState<MobileSwarmSelection | null>(null)
  const open = isAntigravity && target !== null && selection?.sessionId === sessionId

  const openBoard = useCallback(
    (initialTab?: MobileSwarmBoardTab, initialMemberName?: string | null) => {
      if (!isAntigravity || !sessionId) {
        return
      }
      setSelection({ sessionId, initialTab, initialMemberName: initialMemberName ?? null })
    },
    [isAntigravity, sessionId]
  )

  const selectMember = useCallback(
    (memberName: string) => openBoard('members', memberName),
    [openBoard]
  )
  const close = useCallback(() => setSelection(null), [])

  const interceptSwarmBoardCommand = useCallback(
    (text: string): boolean => {
      if (!isAntigravity || !sessionId || !isStructuredAgentSessionSwarmBoardCommand(text)) {
        return false
      }
      openBoard('overview', null)
      if (draftKey) {
        let cleared = false
        setMobileNativeChatDraftText(draftKey, (current) => {
          if (current.trim() === text.trim()) {
            cleared = true
            return ''
          }
          return current
        })
        if (cleared) {
          onComposerTextChange?.('')
        }
      }
      return true
    },
    [draftKey, isAntigravity, onComposerTextChange, openBoard, sessionId]
  )

  const insertMention = useCallback(
    (mentionText: string) => {
      setSelection(null)
      if (!draftKey) {
        return
      }
      editMobileNativeChatDraft(draftKey, (prev) => {
        const next =
          prev.length === 0 || /\s$/.test(prev) ? `${prev}${mentionText}` : `${prev} ${mentionText}`
        onComposerTextChange?.(next)
        return next
      })
    },
    [draftKey, onComposerTextChange]
  )

  const strip =
    state.hasSwarm && state.snapshot ? (
      <MobileSwarmStatusStrip
        snapshot={state.snapshot}
        onOpenBoard={openBoard}
        onSelectMember={selectMember}
      />
    ) : null

  const sheet = target ? (
    <MobileSwarmBoardSheet
      open={open}
      onClose={close}
      target={target}
      state={state}
      initialTab={selection?.initialTab}
      initialMemberName={selection?.initialMemberName}
      onInsertMention={insertMention}
    />
  ) : null

  return { interceptSwarmBoardCommand, strip, sheet }
}
