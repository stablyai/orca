import { useCallback, useLayoutEffect, useMemo, useState } from 'react'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  reconcileNativeChatExpandedKey,
  type NativeChatExpandedKeyAlias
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
  onToggleExpandedTurn?: (turnKey: string, alias?: NativeChatExpandedKeyAlias) => void
  onReconcileExpandedTurn?: (from: string, to: string) => void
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
  useLayoutEffect(() => {
    if (reanchored) {
      onReconcileExpandedTurn?.(reanchored.from, reanchored.to)
    }
  }, [reanchored, onReconcileExpandedTurn])
  const effectiveExpandedTurnKeys = useMemo(
    () =>
      reanchored
        ? reconcileNativeChatExpandedKey(expandedTurnKeys, reanchored.from, reanchored.to)
        : expandedTurnKeys,
    [expandedTurnKeys, reanchored]
  )
  const toggleExpandedTurn = useCallback(
    (key: string) => onToggleExpandedTurn?.(key, reanchored),
    [reanchored, onToggleExpandedTurn]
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
    structureRows,
    turnKeys,
    partialTurnKey,
    foldedCutTurnKey
  ])
}
