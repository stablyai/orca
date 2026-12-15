// A mascot drawn from its bundled bitmap on a tile of its color, as mobile draws it. The SVG's blur
// filters cost new GPU programs at each size drawn, which desktop tiles and carousels avoid here.
import { useCallback, useState } from 'react'
import type React from 'react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { cn } from '@/lib/class-names'
import {
  useBotMascotTileLook,
  type BotMascotTileLook,
  type BotOutfitArt,
  type BotPictureSize
} from './bot-mascot-look'
import { observeMascotTileSizeCategory, type MascotTileSizeCategory } from './bot-mascot-look-scale'
import {
  reportMascotAssetError,
  reportMascotAssetLoaded,
  useOutfitSheetAttempt
} from './bot-mascot-look-sheet'
import {
  mascotLookSignature,
  type MascotImageSlot,
  type ResolvedMascotLook
} from './bot-mascot-look-stage-state'
import { useMascotTileLayers } from './bot-mascot-look-stage'
import type { BotOutfitSprite } from './bot-outfit-art'
import type { BotMascotId } from '../../../../shared/bot-avatar'
import type { BotAvatarOutfit } from '../../../../shared/bots/bot-avatar-outfit'
import {
  DEFAULT_BOT_AVATAR_COLOR,
  isDarkBotAvatarColor
} from '../../../../shared/bots/bot-avatar-color'

const BITMAPS = import.meta.glob<string>('../../../../shared/bot-mascots/*.webp', {
  query: '?url',
  import: 'default',
  eager: true
})

function bitmap(name: string): string | undefined {
  return BITMAPS[`../../../../shared/bot-mascots/${name}.webp`]
}

/** Renders a bundled mascot base/rim WebP with zero-delay initial paint, bounded reconnect retries
 *  on failure, and instant remount recovery when another instance loads the same URL cleanly. */
function MascotAssetImage({ src }: { src: string | undefined }): React.JSX.Element | null {
  const [assetState, setAssetState] = useState<{
    src: string | undefined
    failed: boolean
    settledAttempt: number | null
  }>({ src, failed: false, settledAttempt: null })

  const current = assetState.src === src ? assetState : { src, failed: false, settledAttempt: null }
  if (assetState.src !== src) {
    setAssetState(current)
  }

  const retryAttempt = useOutfitSheetAttempt(current.failed && src ? src : null)
  if (!src) {
    return null
  }
  if (current.failed && (retryAttempt === null || retryAttempt <= 0)) {
    return null
  }
  const activeAttempt = current.failed ? retryAttempt : null
  const imageKey =
    activeAttempt !== null
      ? `${src}:${activeAttempt}`
      : current.settledAttempt !== null
        ? `${src}:${current.settledAttempt}`
        : src
  return (
    <img
      key={imageKey}
      src={src}
      alt=""
      decoding="async"
      draggable={false}
      onLoad={() => {
        if (activeAttempt !== null) {
          setAssetState({ src, failed: false, settledAttempt: activeAttempt })
        }
        reportMascotAssetLoaded(src)
      }}
      onError={() => {
        setAssetState({ src, failed: true, settledAttempt: null })
        reportMascotAssetError(src, activeAttempt)
      }}
      className="absolute inset-0 size-full"
    />
  )
}

/** Over a picture being replaced by one still being made. */
export function BotPictureGeneratingVeil(): React.JSX.Element {
  return (
    <span className="absolute inset-0 flex items-center justify-center rounded-[inherit] bg-black/40 text-white">
      <LoadingSpinner className="size-1/2 max-h-4 max-w-4" />
    </span>
  )
}

/** Draws one sprite slice from an outfit WebP sheet filling its clipped parent box. */
function OutfitSprite({
  sprite,
  slot,
  onLoad,
  onError
}: {
  sprite: BotOutfitSprite
  slot?: MascotImageSlot
  onLoad?: (event: React.SyntheticEvent<HTMLImageElement>) => void
  onError?: () => void
}): React.JSX.Element {
  const [sheetW, sheetH] = sprite.sheetSize
  const [sx, sy, sw, sh] = sprite.rect
  return (
    <img
      src={sprite.sheet}
      alt=""
      data-mascot-slot={slot}
      // Off the paint path: the mascot draws at once and its outfit joins when decoded.
      decoding="async"
      draggable={false}
      onLoad={onLoad}
      onError={onError}
      style={{
        width: `${(sheetW / sw) * 100}%`,
        height: `${(sheetH / sh) * 100}%`,
        transform: `translate(${-(sx / sheetW) * 100}%, ${-(sy / sheetH) * 100}%)`
      }}
      className="pointer-events-none block max-w-none"
    />
  )
}

// The art's place on the 128 px tile, as a share of the tile, so it fits any tile size.
export function OutfitArt({
  art,
  slot,
  onLoad,
  onError
}: {
  art: BotOutfitArt
  slot?: MascotImageSlot
  onLoad?: (event: React.SyntheticEvent<HTMLImageElement>) => void
  onError?: () => void
}): React.JSX.Element {
  const [x, y, width, height] = art.at.map((v) => `${(v / 128) * 100}%`)
  return (
    <span
      style={{ left: x, top: y, width, height }}
      className="pointer-events-none absolute overflow-hidden"
    >
      <OutfitSprite sprite={art.sprite} slot={slot} onLoad={onLoad} onError={onError} />
    </span>
  )
}

function MascotLookLayers({
  onNode,
  look,
  hidden,
  onSlotLoad,
  onSlotError
}: {
  onNode?: (node: HTMLSpanElement | null) => (() => void) | void
  look: ResolvedMascotLook
  hidden: boolean
  onSlotLoad?: (
    slot: MascotImageSlot,
    url: string,
    event: React.SyntheticEvent<HTMLImageElement>
  ) => void
  onSlotError?: (url: string) => void
}): React.JSX.Element {
  return (
    <span
      ref={onNode}
      className={cn('pointer-events-none absolute inset-0', hidden && 'opacity-0')}
    >
      {look.face ? (
        <span className="pointer-events-none absolute inset-0 overflow-hidden">
          <OutfitSprite
            sprite={look.face}
            slot="face"
            onLoad={onSlotLoad ? (event) => onSlotLoad('face', look.face!.sheet, event) : undefined}
            onError={onSlotError ? () => onSlotError(look.face!.sheet) : undefined}
          />
        </span>
      ) : null}
      {look.outfit ? (
        <OutfitArt
          art={look.outfit}
          slot="outfit"
          onLoad={
            onSlotLoad
              ? (event) => onSlotLoad('outfit', look.outfit!.sprite.sheet, event)
              : undefined
          }
          onError={onSlotError ? () => onSlotError(look.outfit!.sprite.sheet) : undefined}
        />
      ) : null}
    </span>
  )
}

export function BotMascotBitmapTile({
  ref,
  id,
  color,
  outfitKey,
  cacheKey = null,
  face,
  outfit,
  fallbackLook,
  className,
  style,
  generating = false
}: {
  ref?: React.Ref<HTMLSpanElement>
  id: BotMascotId
  color: string | null | undefined
  /** Identifies which outfit `face`/`outfit` belong to so resolution upgrades retain the last
   *  complete rendered layers until the new sheet decodes, clearing immediately on identity change. */
  outfitKey?: BotAvatarOutfit | null
  /** Bounded cache key for seeding warm remounts without flashing bare base artwork. */
  cacheKey?: string | null
  /** The mascot an outfit redraws (the eyes looking down), baked like the bitmaps here. */
  face?: BotOutfitSprite | null
  /** Drawn over the mascot, apart from the tile so a new color never redraws it. */
  outfit?: BotOutfitArt | null
  /** Small-sheet fallback staged independently if an auto-upgraded large sheet fails before any layer is visible. */
  fallbackLook?: BotMascotTileLook | null
  className?: string
  style?: React.CSSProperties
  /** A new picture is being made: a light veil with a spinner, the current face still showing. */
  generating?: boolean
}): React.JSX.Element {
  const tile = color ?? DEFAULT_BOT_AVATAR_COLOR
  const rim = isDarkBotAvatarColor(tile) ? bitmap(`${id}-rim`) : undefined
  const primaryTarget: ResolvedMascotLook | null =
    face || outfit ? { face: face ?? null, outfit: outfit ?? null } : null
  const primarySignature = primaryTarget ? mascotLookSignature(primaryTarget) : null
  const fallbackTarget: ResolvedMascotLook | null =
    fallbackLook && (fallbackLook.face || fallbackLook.outfit) ? fallbackLook : null
  // Any change to mascot, outfit (including removal to null), or direct-prop signature clears retained state.
  const identityKey =
    outfitKey !== undefined ? `${id}|${outfitKey ?? ''}` : `${id}|${primarySignature ?? ''}`

  const {
    visible,
    renderedLayers,
    registerStageNode,
    onStageSlotLoad,
    onStageSlotError,
    onVisibleSlotError
  } = useMascotTileLayers({ identityKey, cacheKey, primaryTarget, fallbackTarget })
  const hideBase = Boolean(visible?.look.face)

  return (
    <span
      ref={ref}
      aria-hidden
      // Preserve decorative mascot tile color & rim contrast in forced-colors mode; controls sit outside.
      style={{ ...style, backgroundColor: tile, forcedColorAdjust: 'none' }}
      className={cn('relative block shrink-0 overflow-hidden', className)}
    >
      {rim ? <MascotAssetImage src={rim} /> : null}
      {!hideBase ? <MascotAssetImage src={bitmap(id)} /> : null}
      {renderedLayers.map((layer) => {
        const activeStage = layer.stage
        return (
          <MascotLookLayers
            key={`${layer.stageId}:${layer.signature}`}
            onNode={activeStage ? (node) => registerStageNode(activeStage.id, node) : undefined}
            look={layer.look}
            hidden={activeStage !== null}
            onSlotLoad={
              activeStage
                ? (slot, url, event) => onStageSlotLoad(activeStage, slot, url, event.currentTarget)
                : undefined
            }
            onSlotError={
              activeStage
                ? (url) => onStageSlotError(activeStage, url)
                : visible
                  ? (url) => onVisibleSlotError(visible, url)
                  : undefined
            }
          />
        )
      })}
      {generating ? <BotPictureGeneratingVeil /> : null}
    </span>
  )
}

/** A mascot bitmap tile that resolves its own outfit layers and upgrades to the large bake when
 *  rendered device pixels exceed 96 px (Retina + zoom), suspending work while hidden/0×0. */
export function DressedBotMascotTile({
  id,
  color,
  outfit,
  size = 'small',
  className,
  style,
  generating = false
}: {
  id: BotMascotId
  color: string | null | undefined
  outfit?: BotAvatarOutfit | null
  size?: BotPictureSize
  className?: string
  style?: React.CSSProperties
  generating?: boolean
}): React.JSX.Element {
  const canMeasure = Boolean(outfit) && typeof ResizeObserver !== 'undefined'
  const [measuredCategory, setMeasuredCategory] = useState<MascotTileSizeCategory>(null)
  // Stable callback ref independent of `size` so toggling compact/large never detaches the observer.
  const attachTile = useCallback((node: HTMLSpanElement | null) => {
    if (!node) {
      return
    }
    const stop = observeMascotTileSizeCategory(node, setMeasuredCategory)
    return () => {
      stop()
      setMeasuredCategory(null)
    }
  }, [])
  const effectiveSize: BotPictureSize | null = !outfit
    ? null
    : !canMeasure
      ? size
      : measuredCategory === null
        ? null
        : size === 'large'
          ? 'large'
          : measuredCategory
  const { look, fallback } = useBotMascotTileLook(id, outfit, effectiveSize, size !== 'large')
  return (
    <BotMascotBitmapTile
      ref={canMeasure ? attachTile : undefined}
      id={id}
      color={color}
      outfitKey={outfit ?? null}
      cacheKey={outfit ? `${id}|${outfit}|${size}` : null}
      face={look.face}
      outfit={look.outfit}
      fallbackLook={fallback}
      className={className}
      style={style}
      generating={generating}
    />
  )
}
