import { useCallback, useLayoutEffect, useMemo, useState } from 'react'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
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
  onToggleExpandedTurn
}: {
  transcriptKey: string
  session: { transcriptIdentity?: string; olderHistoryGeneration: number }
  loadedMessageIds?: ReadonlySet<string>
  structureRows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  expandedTurnKeys: ReadonlySet<string>
  onToggleExpandedTurn?: (turnKey: string) => void
}) {
  const visitKey = `${transcriptKey}:${session.transcriptIdentity ?? ''}:${session.olderHistoryGeneration}`
  const [paintedSuffix] = useState(createPaintedSuffixCut)
  const paintedCut = useMemo(() => {
    const cut = paintedSuffix.read(visitKey, loadedMessageIds)
    return nativeChatResolvePaintedCut(structureRows, turnKeys, cut)
  }, [paintedSuffix, visitKey, structureRows, turnKeys, loadedMessageIds])
  const reanchored = useMemo(
    () => nativeChatReanchoredExpanded(expandedTurnKeys, paintedCut),
    [expandedTurnKeys, paintedCut]
  )
  const effectiveExpandedTurnKeys = useMemo(
    () => (reanchored ? new Set([...expandedTurnKeys, reanchored.to]) : expandedTurnKeys),
    [expandedTurnKeys, reanchored]
  )
  const toggleExpandedTurn = useCallback(
    (key: string) => onToggleExpandedTurn?.(reanchored?.to === key ? reanchored.from : key),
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
    readCurrent,
    structureRows,
    turnKeys,
    partialTurnKey,
    foldedCutTurnKey
  ])
}
