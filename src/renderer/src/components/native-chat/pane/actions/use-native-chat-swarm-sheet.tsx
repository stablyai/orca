// Desktop Native Chat Swarm Board sheet state, Alt+S shortcut, @mention insertion, and subagent drill-down.

import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react'
import type { StructuredAgentSubagentRoster } from '../../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type { SwarmTarget } from '../../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatComposerHandle } from '../../composer/native-chat-composer-types'
import { openNativeChatSubagent } from '../../subagents/native-chat-open-subagent'
import { SwarmBoardSheet, type SwarmBoardTab } from '../../swarm/SwarmBoardSheet'
import {
  useSwarmBoardState,
  type UseSwarmBoardStateResult
} from '../../swarm/use-swarm-board-state'

type SheetSelection = {
  sessionId: string
  initialTab?: SwarmBoardTab
  initialMemberName?: string | null
}

export type NativeChatSwarmStripProps = {
  swarmState: UseSwarmBoardStateResult
  onOpenSwarmBoard: (initialTab?: SwarmBoardTab) => void
  onSelectSwarmMember: (memberName: string, conversationId: string) => void
}

export function useNativeChatSwarmSheet(
  pane: {
    sessionId: string
    agent: string
    target: RuntimeClientTarget
    isVisible: boolean
    isFocusedGroup: boolean
  },
  host: {
    paneKey: string
    composerRef: RefObject<NativeChatComposerHandle | null>
    focusComposer: () => void
    controller: { subagentRoster?: StructuredAgentSubagentRoster }
  }
): {
  openFromCommand: (() => void) | undefined
  stripProps: NativeChatSwarmStripProps
  sheet: React.JSX.Element | null
} {
  const { paneKey, composerRef, focusComposer, controller } = host
  const { subagentRoster } = controller
  const { sessionId, isVisible, isFocusedGroup } = pane
  const isAntigravity = pane.agent === 'antigravity'
  const target = useMemo<SwarmTarget | null>(
    () => (sessionId ? { kind: 'session', sessionId } : null),
    [sessionId]
  )
  const state = useSwarmBoardState({ target, enabled: isAntigravity, runtimeTarget: pane.target })
  const [selection, setSelection] = useState<SheetSelection | null>(null)
  const open = isAntigravity && target !== null && selection?.sessionId === sessionId

  const openBoard = useCallback(
    (initialTab?: SwarmBoardTab, initialMemberName?: string | null) => {
      if (!isAntigravity || !sessionId) {
        return
      }
      setSelection({ sessionId, initialTab, initialMemberName: initialMemberName ?? null })
    },
    [isAntigravity, sessionId]
  )

  const openFromCommand = useCallback(() => openBoard('overview', null), [openBoard])
  const selectMember = useCallback(
    (memberName: string) => openBoard('members', memberName),
    [openBoard]
  )
  const close = useCallback(() => {
    setSelection(null)
    focusComposer()
  }, [focusComposer])

  const insertMention = useCallback(
    (mentionText: string) => {
      setSelection(null)
      composerRef.current?.insertTypedText(mentionText)
      composerRef.current?.focus({ caretAtEnd: true, glow: true })
    },
    [composerRef]
  )

  const openSubagentTranscript = useCallback(
    (_memberName: string, conversationId: string): boolean => {
      if (!subagentRoster?.has(conversationId)) {
        return false
      }
      setSelection(null)
      openNativeChatSubagent(paneKey, conversationId)
      return true
    },
    [paneKey, subagentRoster]
  )

  useEffect(() => {
    if (!isVisible || !isFocusedGroup || !isAntigravity || (!state.hasSwarm && !open)) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.repeat ||
        event.isComposing ||
        event.code !== 'KeyS' ||
        !event.altKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey
      ) {
        return
      }
      // Prevent macOS Option+S from inserting `ß` into the composer.
      event.preventDefault()
      event.stopPropagation()
      if (open) {
        close()
      } else {
        openBoard('overview', null)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [close, isAntigravity, isFocusedGroup, isVisible, open, openBoard, state.hasSwarm])

  const sheet = target ? (
    <SwarmBoardSheet
      open={open}
      onClose={close}
      target={target}
      state={state}
      initialTab={selection?.initialTab}
      initialMemberName={selection?.initialMemberName}
      onInsertMention={insertMention}
      onOpenSubagentTranscript={openSubagentTranscript}
    />
  ) : null

  return {
    openFromCommand: isAntigravity ? openFromCommand : undefined,
    stripProps: {
      swarmState: state,
      onOpenSwarmBoard: openBoard,
      onSelectSwarmMember: selectMember
    },
    sheet
  }
}
