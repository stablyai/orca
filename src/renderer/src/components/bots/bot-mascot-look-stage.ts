// React hook for BotMascotBitmapTile staging: independent primary/fallback stages, primary-to-fallback
// handoff on large metadata arrival, deduplicated decodes, and React <Activity> hide/reveal resume.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BotMascotTileLook } from './bot-mascot-look'
import {
  evictDecodedMascotLooksForUrl,
  peekDecodedMascotLook,
  rememberDecodedMascotLook,
  touchDecodedMascotLook
} from './bot-mascot-look-cache'
import {
  reportOutfitSheetError,
  reportOutfitSheetPromoted,
  useOutfitSheetAttempt
} from './bot-mascot-look-sheet'
import {
  buildRenderedMascotLayers,
  decodeMascotSlot,
  failMascotStage,
  mascotLookSignature,
  mascotLookUrls,
  nextStageFor,
  resumeCompleteImages,
  type ActiveMascotStage,
  type ActiveStageIds,
  type MascotImageSlot,
  type MascotTileDisplayState,
  type PendingDecodes,
  type RenderedMascotLayer,
  type VisibleMascotLayer
} from './bot-mascot-look-stage-state'

type LookAttemptState = {
  ready: boolean
  failed: boolean
  attemptKey: string
  attempts: Record<string, number>
}

function useLookAttempts(look: BotMascotTileLook | null): LookAttemptState {
  const urls = look ? mascotLookUrls(look) : []
  const firstSheet = urls[0] ?? null
  const secondSheet = urls[1] ?? null
  const first = useOutfitSheetAttempt(firstSheet)
  const second = useOutfitSheetAttempt(secondSheet)
  const attempts: Record<string, number> = {}
  if (firstSheet && first !== null && first > 0) {
    attempts[firstSheet] = first
  }
  if (secondSheet && second !== null && second > 0) {
    attempts[secondSheet] = second
  }
  return {
    ready:
      (!firstSheet || (first !== null && first > 0)) &&
      (!secondSheet || (second !== null && second > 0)),
    failed: first === -1 || second === -1,
    attemptKey: `${first ?? ''}:${second ?? ''}`,
    attempts
  }
}

export function useMascotTileLayers({
  identityKey,
  primaryTarget,
  fallbackTarget
}: {
  identityKey: string
  primaryTarget: BotMascotTileLook | null
  fallbackTarget: BotMascotTileLook | null
}): {
  visible: VisibleMascotLayer | null
  renderedLayers: readonly RenderedMascotLayer[]
  checkCachedLayer: ((node: HTMLSpanElement | null) => void) | undefined
  registerStageNode: (stageId: number, node: HTMLSpanElement | null) => () => void
  onStageSlotLoad: (
    stage: ActiveMascotStage,
    slot: MascotImageSlot,
    url: string,
    img: HTMLImageElement
  ) => void
  onStageSlotError: (stage: ActiveMascotStage, url: string) => void
  onVisibleSlotError: (activeVisible: VisibleMascotLayer, url: string) => void
} {
  const primarySignature = primaryTarget ? mascotLookSignature(primaryTarget) : null
  const rawFallbackSig = fallbackTarget ? mascotLookSignature(fallbackTarget) : null
  const distinctFallback =
    fallbackTarget && rawFallbackSig !== primarySignature ? fallbackTarget : null
  const fallbackSignature = distinctFallback ? rawFallbackSig : null

  const [tileState, setTileState] = useState<MascotTileDisplayState>(() => {
    const cached = peekDecodedMascotLook(primaryTarget?.cacheKey ?? null)
    const reusable = cached && primarySignature && mascotLookSignature(cached) === primarySignature
    return {
      identityKey,
      lastStageId: 0,
      fallbackEngaged: false,
      visible: reusable ? { id: 0, signature: primarySignature, look: cached, attempts: {} } : null,
      primaryStage: null,
      fallbackStage: null
    }
  })

  const sameIdentity = tileState.identityKey === identityKey
  const previous = tileState.visible
  let visible = sameIdentity ? previous : null
  // Picker changes often move both crops within the same decoded sheets.
  if (
    previous &&
    primaryTarget &&
    primarySignature &&
    (!sameIdentity || previous.signature !== primarySignature) &&
    previous.look.face?.sheet === primaryTarget.face?.sheet &&
    previous.look.outfit?.sprite.sheet === primaryTarget.outfit?.sprite.sheet
  ) {
    visible = { id: previous.id, signature: primarySignature, look: primaryTarget, attempts: {} }
  }
  const primaryAttempts = useLookAttempts(
    visible?.signature === primarySignature ? null : primaryTarget
  )
  const currentPrimary = sameIdentity ? tileState.primaryStage : null
  const currentFallback = sameIdentity ? tileState.fallbackStage : null
  // When large JSON lands mid-decode of small primary, transfer the in-flight small stage to fallback.
  const transferredPrimary =
    !visible &&
    distinctFallback &&
    fallbackSignature &&
    currentPrimary &&
    currentPrimary.signature === fallbackSignature &&
    primarySignature !== fallbackSignature
      ? currentPrimary
      : null
  const wantFallback = Boolean(
    distinctFallback &&
    !visible &&
    ((sameIdentity && tileState.fallbackEngaged) ||
      primaryAttempts.failed ||
      transferredPrimary !== null)
  )
  const fallbackAttempts = useLookAttempts(wantFallback ? distinctFallback : null)

  const primarySpecKey =
    primaryTarget &&
    primarySignature &&
    primaryAttempts.ready &&
    visible?.signature !== primarySignature
      ? `${identityKey}|${primarySignature}|${primaryAttempts.attemptKey}`
      : null
  const fallbackSpecKey =
    wantFallback && distinctFallback && fallbackSignature && fallbackAttempts.ready
      ? `${identityKey}|${fallbackSignature}|${fallbackAttempts.attemptKey}`
      : null

  if (
    !sameIdentity ||
    visible !== previous ||
    tileState.fallbackEngaged !== wantFallback ||
    (currentPrimary?.specKey ?? null) !== primarySpecKey ||
    (currentFallback?.specKey ?? null) !== fallbackSpecKey
  ) {
    const primaryCandidate =
      currentPrimary?.specKey === primarySpecKey
        ? currentPrimary
        : currentFallback?.specKey === primarySpecKey
          ? currentFallback
          : null
    const primaryResult = nextStageFor(
      primaryCandidate,
      primarySpecKey,
      primaryTarget,
      primarySignature,
      primaryAttempts.attempts,
      tileState.lastStageId
    )
    const fallbackResult =
      transferredPrimary && fallbackSpecKey
        ? {
            stage: {
              ...transferredPrimary,
              specKey: fallbackSpecKey,
              attempts: fallbackAttempts.attempts
            },
            lastStageId: primaryResult.lastStageId
          }
        : nextStageFor(
            currentFallback,
            fallbackSpecKey,
            distinctFallback,
            fallbackSignature,
            fallbackAttempts.attempts,
            primaryResult.lastStageId
          )
    setTileState({
      identityKey,
      lastStageId: fallbackResult.lastStageId,
      fallbackEngaged: wantFallback,
      visible,
      primaryStage: primaryResult.stage,
      fallbackStage: fallbackResult.stage
    })
  }

  const primaryStage =
    sameIdentity && currentPrimary?.specKey === primarySpecKey ? currentPrimary : null
  const fallbackStage =
    sameIdentity && currentFallback?.specKey === fallbackSpecKey ? currentFallback : null

  const activeStagesRef = useRef<ActiveStageIds>({ primary: 0, fallback: 0 })
  const pendingDecodesRef = useRef<PendingDecodes>(new WeakMap())
  const stageNodesRef = useRef<Map<number, HTMLSpanElement>>(new Map())

  // Guards async callbacks against superseded stages/unmount and resumes already-complete images on reveal.
  useLayoutEffect(() => {
    activeStagesRef.current = {
      primary: primaryStage?.id ?? 0,
      fallback: fallbackStage?.id ?? 0
    }
    resumeCompleteImages(
      activeStagesRef,
      pendingDecodesRef,
      stageNodesRef,
      setTileState,
      primaryStage
    )
    resumeCompleteImages(
      activeStagesRef,
      pendingDecodesRef,
      stageNodesRef,
      setTileState,
      fallbackStage
    )
    return () => {
      activeStagesRef.current = { primary: 0, fallback: 0 }
    }
  }, [primaryStage, fallbackStage])

  const creditedLayerRef = useRef<VisibleMascotLayer | null>(null)
  useEffect(() => {
    if (!visible) {
      return
    }
    // Activity replays effects on reveal without a new promotion.
    if (creditedLayerRef.current === visible) {
      touchDecodedMascotLook(visible.look)
      return
    }
    creditedLayerRef.current = visible
    rememberDecodedMascotLook(visible.look)
    for (const [url, attemptId] of Object.entries(visible.attempts)) {
      reportOutfitSheetPromoted(url, attemptId)
    }
  }, [visible])

  // Verify the actual images before paint in case the browser evicted a previously decoded sheet.
  const checkCachedLayer = useCallback(
    (node: HTMLSpanElement | null) => {
      if (!node || !visible) {
        return
      }
      for (const image of node.querySelectorAll<HTMLImageElement>('img[data-mascot-slot]')) {
        if (!image.complete || !image.naturalWidth) {
          setTileState((prev) => (prev.visible === visible ? { ...prev, visible: null } : prev))
          return
        }
      }
    },
    [visible]
  )

  return {
    visible,
    renderedLayers: buildRenderedMascotLayers(visible, primaryStage, fallbackStage),
    checkCachedLayer: visible?.id === 0 ? checkCachedLayer : undefined,
    registerStageNode: (stageId, node) => {
      if (node) {
        stageNodesRef.current.set(stageId, node)
      }
      return () => {
        stageNodesRef.current.delete(stageId)
      }
    },
    onStageSlotLoad: (stage, slot, url, img) =>
      decodeMascotSlot(activeStagesRef, pendingDecodesRef, setTileState, stage, slot, url, img),
    onStageSlotError: (stage, url) => failMascotStage(activeStagesRef, setTileState, stage, url),
    onVisibleSlotError: (activeVisible, url) => {
      evictDecodedMascotLooksForUrl(url)
      const attemptId = activeVisible.attempts[url]
      if (attemptId !== undefined) {
        reportOutfitSheetError(url, attemptId)
      }
      setTileState((prev) =>
        prev.visible?.signature === activeVisible.signature ? { ...prev, visible: null } : prev
      )
    }
  }
}
