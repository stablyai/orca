// Pure state types, layer builders, and deduplicated decode helpers for BotMascotBitmapTile staging.
import type React from 'react'
import type { BotOutfitArt } from './bot-mascot-look'
import type { BotOutfitSprite } from './bot-outfit-art'
import { evictDecodedMascotLooksForUrl } from './bot-mascot-look-cache'
import { reportOutfitSheetError } from './bot-mascot-look-sheet'

export type ResolvedMascotLook = { face: BotOutfitSprite | null; outfit: BotOutfitArt | null }
export type MascotImageSlot = 'face' | 'outfit'
export type LayerAttempts = Readonly<Record<string, number>>
export type MascotStageRole = 'primary' | 'fallback'
export type ActiveStageIds = { primary: number; fallback: number }
export type ImageDecodeRecord = { stageId: number; status: 'pending' | 'done' }
export type PendingDecodes = WeakMap<HTMLImageElement, ImageDecodeRecord>

export type VisibleMascotLayer = {
  id: number
  cacheKey: string | null
  signature: string
  look: ResolvedMascotLook
  attempts: LayerAttempts
}

export type ActiveMascotStage = {
  id: number
  cacheKey: string | null
  specKey: string
  signature: string
  look: ResolvedMascotLook
  attempts: LayerAttempts
  loadedSlots: readonly MascotImageSlot[]
}

export type MascotTileDisplayState = {
  identityKey: string
  lastStageId: number
  fallbackEngaged: boolean
  visible: VisibleMascotLayer | null
  primaryStage: ActiveMascotStage | null
  fallbackStage: ActiveMascotStage | null
}

export type RenderedMascotLayer =
  | { role: 'visible'; stageId: number; signature: string; look: ResolvedMascotLook; stage: null }
  | {
      role: MascotStageRole
      stageId: number
      signature: string
      look: ResolvedMascotLook
      stage: ActiveMascotStage
    }

export function mascotLookUrls(look: ResolvedMascotLook): string[] {
  const urls: string[] = []
  if (look.face) {
    urls.push(look.face.sheet)
  }
  if (look.outfit && !urls.includes(look.outfit.sprite.sheet)) {
    urls.push(look.outfit.sprite.sheet)
  }
  return urls
}

export function mascotRequiredSlots(look: ResolvedMascotLook): readonly MascotImageSlot[] {
  if (look.face && look.outfit) {
    return ['face', 'outfit']
  }
  return look.face ? ['face'] : look.outfit ? ['outfit'] : []
}

export function mascotLookSignature(look: ResolvedMascotLook): string {
  const faceKey = look.face ? `${look.face.sheet}:${look.face.rect.join(',')}` : ''
  const outfitKey = look.outfit
    ? `${look.outfit.sprite.sheet}:${look.outfit.sprite.rect.join(',')}`
    : ''
  return `${faceKey}|${outfitKey}`
}

export function isStageActive(
  activeStagesRef: React.RefObject<ActiveStageIds>,
  stageId: number
): boolean {
  const current = activeStagesRef.current
  return stageId > 0 && (current.primary === stageId || current.fallback === stageId)
}

export function applyStageSlotLoaded(
  prev: MascotTileDisplayState,
  stageId: number,
  slot: MascotImageSlot
): MascotTileDisplayState {
  const role: MascotStageRole | null =
    prev.primaryStage?.id === stageId
      ? 'primary'
      : prev.fallbackStage?.id === stageId
        ? 'fallback'
        : null
  if (!role) {
    return prev
  }
  const active = role === 'primary' ? prev.primaryStage! : prev.fallbackStage!
  const nextSlots = active.loadedSlots.includes(slot)
    ? active.loadedSlots
    : [...active.loadedSlots, slot]
  if (mascotRequiredSlots(active.look).every((needed) => nextSlots.includes(needed))) {
    const promoted: VisibleMascotLayer = {
      id: active.id,
      cacheKey: active.cacheKey,
      signature: active.signature,
      look: active.look,
      attempts: active.attempts
    }
    // Primary promotion ends any fallback stage; fallback promotion preserves an in-flight primary retry.
    return {
      ...prev,
      fallbackEngaged: false,
      visible: promoted,
      primaryStage: role === 'primary' ? null : prev.primaryStage,
      fallbackStage: null
    }
  }
  if (nextSlots === active.loadedSlots) {
    return prev
  }
  const updated = { ...active, loadedSlots: nextSlots }
  return role === 'primary'
    ? { ...prev, primaryStage: updated }
    : { ...prev, fallbackStage: updated }
}

export function clearFailedStage(
  prev: MascotTileDisplayState,
  stageId: number
): MascotTileDisplayState {
  if (prev.primaryStage?.id === stageId) {
    return { ...prev, primaryStage: null }
  }
  if (prev.fallbackStage?.id === stageId) {
    return { ...prev, fallbackStage: null }
  }
  return prev
}

export function nextStageFor(
  current: ActiveMascotStage | null,
  cacheKey: string | null,
  specKey: string | null,
  look: ResolvedMascotLook | null,
  signature: string | null,
  attempts: Record<string, number>,
  nextId: number
): { stage: ActiveMascotStage | null; lastStageId: number } {
  if ((current?.specKey ?? null) === specKey) {
    return { stage: current, lastStageId: nextId }
  }
  if (look && signature && specKey) {
    const id = nextId + 1
    return {
      stage: { id, cacheKey, specKey, signature, look, attempts, loadedSlots: [] },
      lastStageId: id
    }
  }
  return { stage: null, lastStageId: nextId }
}

export function buildRenderedMascotLayers(
  visible: VisibleMascotLayer | null,
  primaryStage: ActiveMascotStage | null,
  fallbackStage: ActiveMascotStage | null
): RenderedMascotLayer[] {
  const layers: RenderedMascotLayer[] = []
  if (visible) {
    layers.push({
      role: 'visible',
      stageId: visible.id,
      signature: visible.signature,
      look: visible.look,
      stage: null
    })
  }
  if (primaryStage) {
    layers.push({
      role: 'primary',
      stageId: primaryStage.id,
      signature: primaryStage.signature,
      look: primaryStage.look,
      stage: primaryStage
    })
  }
  if (fallbackStage) {
    layers.push({
      role: 'fallback',
      stageId: fallbackStage.id,
      signature: fallbackStage.signature,
      look: fallbackStage.look,
      stage: fallbackStage
    })
  }
  return layers
}

export function failMascotStage(
  activeStagesRef: React.RefObject<ActiveStageIds>,
  setTileState: React.Dispatch<React.SetStateAction<MascotTileDisplayState>>,
  stage: ActiveMascotStage,
  url: string
): void {
  if (!isStageActive(activeStagesRef, stage.id)) {
    return
  }
  evictDecodedMascotLooksForUrl(url)
  const attemptId = stage.attempts[url]
  if (attemptId !== undefined) {
    reportOutfitSheetError(url, attemptId)
  }
  setTileState((prev) => clearFailedStage(prev, stage.id))
}

export function decodeMascotSlot(
  activeStagesRef: React.RefObject<ActiveStageIds>,
  pendingDecodesRef: React.RefObject<PendingDecodes>,
  setTileState: React.Dispatch<React.SetStateAction<MascotTileDisplayState>>,
  stage: ActiveMascotStage,
  slot: MascotImageSlot,
  url: string,
  img: HTMLImageElement
): void {
  if (
    !isStageActive(activeStagesRef, stage.id) ||
    stage.loadedSlots.includes(slot) ||
    pendingDecodesRef.current.get(img)?.stageId === stage.id
  ) {
    return
  }
  pendingDecodesRef.current.set(img, { stageId: stage.id, status: 'pending' })
  const clearPending = (): void => {
    if (pendingDecodesRef.current.get(img)?.stageId === stage.id) {
      pendingDecodesRef.current.delete(img)
    }
  }
  const commit = (): void => {
    if (!isStageActive(activeStagesRef, stage.id)) {
      clearPending()
      return
    }
    pendingDecodesRef.current.set(img, { stageId: stage.id, status: 'done' })
    setTileState((prev) => applyStageSlotLoaded(prev, stage.id, slot))
  }
  const fail = (): void => {
    clearPending()
    failMascotStage(activeStagesRef, setTileState, stage, url)
  }
  if (typeof img.decode === 'function') {
    img.decode().then(commit, fail)
  } else {
    commit()
  }
}

export function resumeCompleteImages(
  activeStagesRef: React.RefObject<ActiveStageIds>,
  pendingDecodesRef: React.RefObject<PendingDecodes>,
  stageNodesRef: React.RefObject<Map<number, HTMLSpanElement>>,
  setTileState: React.Dispatch<React.SetStateAction<MascotTileDisplayState>>,
  activeStage: ActiveMascotStage | null
): void {
  if (!activeStage) {
    return
  }
  const container = stageNodesRef.current.get(activeStage.id)
  if (!container) {
    return
  }
  for (const img of container.querySelectorAll<HTMLImageElement>('img[data-mascot-slot]')) {
    if (!img.complete || pendingDecodesRef.current.get(img)?.stageId === activeStage.id) {
      continue
    }
    const slot: MascotImageSlot = img.dataset.mascotSlot === 'face' ? 'face' : 'outfit'
    if (activeStage.loadedSlots.includes(slot)) {
      continue
    }
    const url =
      slot === 'face' ? activeStage.look.face?.sheet : activeStage.look.outfit?.sprite.sheet
    if (!url) {
      continue
    }
    if (img.naturalWidth === 0) {
      failMascotStage(activeStagesRef, setTileState, activeStage, url)
    } else {
      decodeMascotSlot(
        activeStagesRef,
        pendingDecodesRef,
        setTileState,
        activeStage,
        slot,
        url,
        img
      )
    }
  }
}
