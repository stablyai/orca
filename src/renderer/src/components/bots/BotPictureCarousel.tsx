// The picture carousel: the current face large, its wrapped neighbours dimmed beside it.
import React, { useLayoutEffect, useState } from 'react'
import { Check, ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotMascotId } from '../../../../shared/bot-avatar'
import { BotAvatarTile } from './BotAvatar'
import type { BotOutfitArt } from './bot-mascot-look'
import type { BotOutfitSprite } from './bot-outfit-art'
import { BotMascotBitmapTile } from './BotMascotBitmapTile'
import { BotPictureVeil } from './BotPictureIntakeLine'

const FACE_CLASS =
  'absolute top-1/2 left-1/2 rounded-xl transition-[transform,opacity] duration-300 ease-out outline-none motion-reduce:transition-none data-[position=current]:z-20 data-[position=current]:cursor-default data-[position=current]:data-pickable:cursor-pointer data-[position=current]:group-focus-visible:ring-[3px] data-[position=current]:group-focus-visible:ring-ring/50 data-[position=hidden]:pointer-events-none data-[position=hidden]:opacity-0 data-[position=neighbour]:z-10 data-[position=neighbour]:opacity-40 data-[position=neighbour]:data-dropping:opacity-20'

/** A picture, or a face that draws itself (Generate): interactive when current, a thumbnail beside it. */
export type BotPictureFace =
  | {
      key: string
      src: string | null
      outfit?: BotOutfitArt | null
      fallback: string
      emojiFallback?: boolean
      /** A mascot, drawn from its bitmap instead of `src`. */
      mascot?: { id: BotMascotId; color: string | null; face?: BotOutfitSprite | null }
      render?: undefined
    }
  | { key: string; render: (current: boolean) => React.ReactNode; label: string }

// Keep the size unitless so the transform also works without CSS typed division.
const NEIGHBOUR_SIZE = 'var(--picture-neighbour-size, 48)'
const NEIGHBOUR_OFFSET = `calc((112 + ${NEIGHBOUR_SIZE}) * 0.5px + 8px)`
const NEIGHBOUR_SCALE = `calc(${NEIGHBOUR_SIZE} / 112)`

/** Signed distance from the current face, the short way round the wrapped list. */
function faceOffset(index: number, current: number, count: number): number {
  const ahead = (((index - current) % count) + count) % count
  return ahead > count / 2 ? ahead - count : ahead
}

function ArrowButton({
  label,
  side,
  onClick
}: {
  label: string
  side: 'left' | 'right'
  onClick: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} onClick={onClick}>
          {side === 'left' ? <ChevronLeft /> : <ChevronRight />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** The current picture large with its wrapped neighbours dimmed beside it; arrows, clicks or ←/→ move,
 *  and a click, Enter or Space on the current picture picks it. */
export function BotPictureCarousel({
  ref,
  faces,
  index,
  description,
  dropping,
  badge,
  onIndexChange,
  onPick
}: {
  ref?: React.Ref<HTMLDivElement>
  faces: readonly BotPictureFace[]
  index: number
  /** A picture is dragged in: the current face shows the drop target. */
  dropping: boolean
  /** Announced when the picture changes, e.g. "Mascot 3 of 20". */
  description: string
  /** Pinned to the current face's bottom-right corner, as the dialog's pencil is to its picture. */
  badge?: React.ReactNode
  onIndexChange: (index: number) => void
  /** The current picture is chosen; not offered for a face that draws itself. */
  onPick?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const count = faces.length
  // Faces slide only for a move the user made, over the list it was made on; a list that changes
  // under them (Generate arriving once its agents are known, a picture taking a slot) lands in place.
  const order = faces.map((face) => face.key).join(' ')
  const [slideOver, setSlideOver] = useState<string | null>(null)
  // A slide ends with its list, so a list put back (a refused upload) never revives it.
  if (slideOver !== null && slideOver !== order) {
    setSlideOver(null)
  }
  const sliding = slideOver === order
  // Every face in view since the slide began, so faces leaving view keep their outfit until it ends,
  // whatever moved the current face (an arrow, or a pasted picture taking Generate).
  const [dressed, setDressed] = useState<ReadonlySet<string>>(() => new Set())
  const [seenIndex, setSeenIndex] = useState(index)
  if (index !== seenIndex) {
    setSeenIndex(index)
    const left = faces.filter((_, i) => Math.abs(faceOffset(i, seenIndex, count)) <= 1)
    setDressed((was) => (sliding ? new Set([...was, ...left.map((face) => face.key)]) : new Set()))
  }
  // The slide lasts a little past the 300 ms move from the latest change of face, however it moved;
  // a layout effect, so the previous timer is cleared in the same commit and can't end the new slide.
  useLayoutEffect(() => {
    if (!sliding) {
      return
    }
    const timer = setTimeout(() => setSlideOver(null), 400)
    return () => clearTimeout(timer)
  }, [sliding, index])
  const go = (next: number): void => {
    if (count < 2) {
      return
    }
    const target = ((next % count) + count) % count
    // The face already current: nothing moves, so nothing slides.
    if (target === index) {
      return
    }
    setSlideOver(order)
    if (!sliding) {
      setDressed(new Set())
    }
    onIndexChange(target)
  }
  const pick = onPick && !faces[index]?.render ? onPick : undefined
  const faceClass = cn(
    FACE_CLASS,
    '@min-[240px]:[--picture-neighbour-size:56]',
    sliding ? 'will-change-[transform,opacity]' : 'transition-none'
  )
  return (
    <div
      ref={ref}
      role="group"
      aria-roledescription="carousel"
      aria-label={t('bots.new.picture', 'Picture')}
      tabIndex={0}
      className={cn(
        'group relative grid h-30 grid-cols-[2rem_minmax(0,1fr)_2rem] items-center gap-1 outline-none',
        count < 2 && '[&>button]:invisible'
      )}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          go(index + (event.key === 'ArrowLeft' ? -1 : 1))
        } else if (
          pick &&
          (event.key === 'Enter' || event.key === ' ') &&
          event.target === event.currentTarget
        ) {
          event.preventDefault()
          pick()
        }
      }}
    >
      <ArrowButton
        label={t('bots.new.previousPicture', 'Previous picture')}
        side="left"
        onClick={() => go(index - 1)}
      />
      <div className="@container relative h-full min-w-0 overflow-hidden">
        {faces.map((face, i) => {
          const offset = faceOffset(i, index, count)
          const distance = Math.abs(offset)
          // Faces past the neighbours wait further out, so they slide in rather than appear.
          const x = `calc(${Math.sign(offset) * (distance > 1 ? 1.4 : 1)} * ${NEIGHBOUR_OFFSET})`
          const position = distance === 0 ? 'current' : distance === 1 ? 'neighbour' : 'hidden'
          // Hidden faces wear nothing, so only the faces in view read and decode outfit art.
          const shown = position !== 'hidden' || (sliding && dressed.has(face.key))
          const style = {
            transform: `translate(calc(-50% + ${x}), -50%) scale(${distance === 0 ? 1 : NEIGHBOUR_SCALE})`
          }
          // A face that draws itself holds its own controls when current, so it isn't a button then.
          if (face.render && distance === 0) {
            return (
              <div
                key={face.key}
                data-face={face.key}
                data-position={position}
                style={style}
                className={faceClass}
              >
                {face.render(true)}
              </div>
            )
          }
          return (
            <button
              key={face.key}
              data-face={face.key}
              type="button"
              tabIndex={-1}
              aria-hidden
              data-position={position}
              data-dropping={dropping || undefined}
              data-pickable={(distance === 0 && pick !== undefined) || undefined}
              onClick={() => (distance === 0 && pick ? pick() : go(i))}
              style={style}
              className={cn(faceClass, 'group/face')}
            >
              {face.render ? (
                face.render(false)
              ) : face.mascot ? (
                <BotMascotBitmapTile
                  id={face.mascot.id}
                  color={face.mascot.color}
                  face={shown ? face.mascot.face : null}
                  outfit={shown ? face.outfit : null}
                  className="size-28 rounded-xl"
                />
              ) : (
                <BotAvatarTile
                  src={face.src}
                  outfit={shown ? face.outfit : null}
                  fallback={face.fallback}
                  emojiFallback={face.emojiFallback}
                  className="size-28 rounded-xl text-4xl"
                />
              )}
              {distance === 0 && dropping ? <BotPictureVeil /> : null}
              {distance === 0 && pick && !dropping ? (
                <span className="pointer-events-none absolute inset-0 hidden items-center justify-center rounded-xl bg-black/[0.03] group-hover/face:flex group-focus-visible:flex">
                  <span className="flex items-center gap-1 rounded-full bg-black/45 px-2 py-0.5 text-xs font-medium text-white">
                    <Check className="size-3.5" />
                    {t('bots.new.usePicture', 'Use')}
                  </span>
                </span>
              ) : null}
            </button>
          )
        })}
      </div>
      {badge ? (
        // Outside the clipped strip so it can overhang the face by 4 px, within the carousel's height.
        <div className="absolute top-[calc(50%+36px)] left-[calc(50%+36px)] z-30">{badge}</div>
      ) : null}
      <ArrowButton
        label={t('bots.new.nextPicture', 'Next picture')}
        side="right"
        onClick={() => go(index + 1)}
      />
      <span className="sr-only" aria-live="polite">
        {description}
      </span>
    </div>
  )
}
