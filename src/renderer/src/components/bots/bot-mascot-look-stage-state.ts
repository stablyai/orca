// Pure state types, layer builders, and deduplicated decode helpers for BotMascotBitmapTile staging.
import type React from 'react'
import type { BotMascotTileLook } from './bot-mascot-look'
import { evictDecodedMascotLooksForUrl, peekDecodedMascotLook } from './bot-mascot-look-cache'
import { reportOutfitSheetError } from './bot-mascot-look-sheet'
import type { BotOutfitSprite } from './bot-outfit-art'

export type MascotImageSlot = 'face' | 'outfit'
export type LayerAttempts = Readonly<Record<string, number>>
export type MascotStageRole = 'primary' | 'fallback'
export type ActiveStageIds = { primary: number; fallback: number }
export type ImageDecodeRecord = { stageId: number; status: 'pending' | 'done' }
export type PendingDecodes = WeakMap<HTMLImageElement, ImageDecodeRecord>

export type VisibleMascotLayer = {
  id: number
  signature: string
  look: BotMascotTileLook
  // A resident seed has no new attempt to credit.
  attempts: LayerAttempts | null
}

export type ActiveMascotStage = {
  id: number
  specKey: string
  signature: string
  look: BotMascotTileLook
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
  | { role: 'visible'; stageId: number; look: BotMascotTileLook; stage: null }
  | {
      role: MascotStageRole
      stageId: number
      look: BotMascotTileLook
      stage: ActiveMascotStage
    }

export function mascotLookUrls(look: BotMascotTileLook): string[] {
  const urls: string[] = []
  if (look.face) {
    urls.push(look.face.sheet)
  }
  if (look.outfit && !urls.includes(look.outfit.sprite.sheet)) {
    urls.push(look.outfit.sprite.sheet)
  }
  return urls
}

export function mascotRequiredSlots(look: BotMascotTileLook): readonly MascotImageSlot[] {
  if (look.face && look.outfit) {
    return ['face', 'outfit']
  }
  return look.face ? ['face'] : look.outfit ? ['outfit'] : []
}

function spriteSignature({ sheet, sheetSize, rect }: BotOutfitSprite): string {
  return `${sheet}:${sheetSize.join(',')}:${rect.join(',')}`
}

export function mascotLookSignature({ face, outfit }: BotMascotTileLook): string {
  const faceKey = face ? spriteSignature(face) : ''
  const outfitKey = outfit ? `${spriteSignature(outfit.sprite)}:${outfit.at.join(',')}` : ''
  return `${faceKey}|${outfitKey}`
}

export function isStageActive(
  activeStagesRef: React.RefObject<ActiveStageIds>,
  stageId: number
): boolean {
  const current = activeStagesRef.current
  return stageId > 0 && (current.primary === stageId || current.fallback === stageId)
}

function promoteStage(
  prev: MascotTileDisplayState,
  active: ActiveMascotStage,
  seed: BotMascotTileLook | null = null
): MascotTileDisplayState {
  const primary = prev.primaryStage?.id === active.id
  if (!primary && prev.fallbackStage?.id !== active.id) {
    return prev
  }
  // A fallback can paint while its primary is still retrying.
  return {
    ...prev,
    fallbackEngaged: false,
    visible: {
      id: active.id,
      signature: active.signature,
      look: seed ?? active.look,
      attempts: seed ? null : active.attempts
    },
    primaryStage: primary ? null : prev.primaryStage,
    fallbackStage: null
  }
}

export function applyStageSlotLoaded(
  prev: MascotTileDisplayState,
  stageId: number,
  slot: MascotImageSlot
): MascotTileDisplayState {
  const active = prev.primaryStage?.id === stageId ? prev.primaryStage : prev.fallbackStage
  if (active?.id !== stageId) {
    return prev
  }
  const nextSlots = active.loadedSlots.includes(slot)
    ? active.loadedSlots
    : [...active.loadedSlots, slot]
  if (mascotRequiredSlots(active.look).every((needed) => nextSlots.includes(needed))) {
    return promoteStage(prev, active)
  }
  if (nextSlots === active.loadedSlots) {
    return prev
  }
  const updated = { ...active, loadedSlots: nextSlots }
  return active === prev.primaryStage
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
  specKey: string | null,
  look: BotMascotTileLook | null,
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
      stage: { id, specKey, signature, look, attempts, loadedSlots: [] },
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
      look: visible.look,
      stage: null
    })
  }
  if (primaryStage) {
    layers.push({
      role: 'primary',
      stageId: primaryStage.id,
      look: primaryStage.look,
      stage: primaryStage
    })
  }
  if (fallbackStage) {
    layers.push({
      role: 'fallback',
      stageId: fallbackStage.id,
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
  const images = container.querySelectorAll<HTMLImageElement>('img[data-mascot-slot]')
  const seed = peekDecodedMascotLook(activeStage.look.cacheKey)
  // A previous decode only counts if every newly mounted slot already has its image.
  if (
    seed &&
    seed.face === activeStage.look.face &&
    seed.outfit === activeStage.look.outfit &&
    images.length === mascotRequiredSlots(seed).length &&
    Array.from(images).every(
      (img) => img.complete && img.naturalWidth > 0 && !pendingDecodesRef.current.has(img)
    )
  ) {
    setTileState((prev) => promoteStage(prev, activeStage, seed))
    return
  }
  for (const img of images) {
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
