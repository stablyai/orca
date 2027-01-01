import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  reconcileNativeChatExpandedKeys,
  type NativeChatExpandedKeyAlias,
  type NativeChatExpandedKeyAliases
} from '../../messages/disclosure/native-chat-expanded-keys'
import {
  createPaintedSuffixCut,
  nativeChatReanchoredExpanded,
  nativeChatResolvePaintedCut
} from './native-chat-transcript-input'

type PaintedSuffixCommitArgs = Parameters<ReturnType<typeof createPaintedSuffixCut>['commit']>[2]

export function useNativeChatPaintedSuffixCut({
  transcriptKey,
  session,
  loadedMessageIds,
  structureRows,
  turnKeys,
  expandedTurnKeys,
  onToggleExpandedTurn,
  onReconcileExpandedTurn
}: {
  transcriptKey: string
  session: {
    transcriptIdentity?: string
    transcriptGeneration?: number
    olderHistoryGeneration: number
  }
  loadedMessageIds?: ReadonlySet<string>
  structureRows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  expandedTurnKeys: ReadonlySet<string>
  onToggleExpandedTurn?: (turnKey: string, aliases?: NativeChatExpandedKeyAliases) => void
  onReconcileExpandedTurn?: (aliases: readonly NativeChatExpandedKeyAlias[]) => void
}) {
  const visitKey = `${transcriptKey}:${session.transcriptIdentity ?? ''}:${session.transcriptGeneration ?? session.olderHistoryGeneration}`
  const [paintedSuffix] = useState(createPaintedSuffixCut)
  const paintedCut = useMemo(() => {
    const cut = paintedSuffix.read(visitKey, loadedMessageIds)
    return nativeChatResolvePaintedCut(structureRows, turnKeys, cut)
  }, [paintedSuffix, visitKey, structureRows, turnKeys, loadedMessageIds])
  const reanchored = useMemo(
    () => nativeChatReanchoredExpanded(expandedTurnKeys, paintedCut),
    [expandedTurnKeys, paintedCut]
  )
  const aliases = paintedCut?.resolvedPartialAliases
  const aliasesRef = useRef(aliases)
  useLayoutEffect(() => {
    aliasesRef.current = aliases
    if (reanchored) {
      onReconcileExpandedTurn?.(reanchored)
    }
  }, [aliases, reanchored, onReconcileExpandedTurn])
  const effectiveExpandedTurnKeys = useMemo(
    () => reconcileNativeChatExpandedKeys(expandedTurnKeys, reanchored),
    [expandedTurnKeys, reanchored]
  )
  const toggleExpandedTurn = useCallback(
    (key: string) => onToggleExpandedTurn?.(key, () => aliasesRef.current),
    [onToggleExpandedTurn]
  )
  return {
    visitKey,
    paintedSuffix,
    paintedCut,
    expandedTurnKeys: effectiveExpandedTurnKeys,
    onToggleExpandedTurn: toggleExpandedTurn
  }
}

export function useNativeChatCommitPaintedSuffix(
  paintedSuffix: ReturnType<typeof createPaintedSuffixCut>,
  visitKey: string,
  loadedMessageIds: ReadonlySet<string> | undefined,
  args: PaintedSuffixCommitArgs
): void {
  const {
    isVisible,
    firstScreen,
    readPhase,
    hasDrawnSlots,
    hasJournal,
    readCurrent,
    openingTail,
    structureRows,
    turnKeys,
    partialTurnKey,
    foldedCutTurnKey
  } = args
  useLayoutEffect(() => {
    paintedSuffix.commit(visitKey, loadedMessageIds, {
      isVisible,
      firstScreen,
      readPhase,
      hasDrawnSlots,
      hasJournal,
      readCurrent,
      openingTail,
      structureRows,
      turnKeys,
      partialTurnKey,
      foldedCutTurnKey
    })
  }, [
    paintedSuffix,
    visitKey,
    loadedMessageIds,
    isVisible,
    firstScreen,
    readPhase,
    hasDrawnSlots,
    hasJournal,
    readCurrent,
    openingTail,
    structureRows,
    turnKeys,
    partialTurnKey,
    foldedCutTurnKey
  ])
}
