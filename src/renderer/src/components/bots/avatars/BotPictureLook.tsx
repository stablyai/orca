// A mascot's look under the picture carousel: its tile color and what it wears.
import { Plus } from 'lucide-react'
import { HangerIcon } from '@/components/icons/HangerIcon'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import { ColorPicker } from '@/components/ui/color-picker'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotMascotId } from '../../../../../shared/bot-avatar'
import {
  BOT_AVATAR_COLORS,
  DEFAULT_BOT_AVATAR_COLOR
} from '../../../../../shared/bots/avatars/bot-avatar-color'
import {
  BOT_AVATAR_OUTFITS,
  type BotAvatarOutfit
} from '../../../../../shared/bots/avatars/bot-avatar-outfit'
import { useBotMascotTileLooks } from './bot-mascot-look'
import { BotMascotBitmapTile } from './BotMascotBitmapTile'

/** The mascot's tile color: the swatches, then any color. */
function BotPictureColors({
  color,
  onChange
}: {
  color: string | null
  onChange: (color: string | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const current = color ?? DEFAULT_BOT_AVATAR_COLOR
  const isCustom = !BOT_AVATAR_COLORS.some((swatch) => swatch === current)
  const names: Record<(typeof BOT_AVATAR_COLORS)[number], string> = {
    '#b3dbf4': t('bots.new.colorSky', 'Sky'),
    '#ffffff': t('bots.new.colorWhite', 'White'),
    '#c9b8e8': t('bots.new.colorLavender', 'Lavender'),
    '#f4c4cf': t('bots.new.colorPink', 'Pink'),
    '#f8cfa8': t('bots.new.colorPeach', 'Peach'),
    '#f6e3a1': t('bots.new.colorButter', 'Butter'),
    '#c5dfb5': t('bots.new.colorSage', 'Sage'),
    '#b5e3d8': t('bots.new.colorMint', 'Mint'),
    '#8fa3b8': t('bots.new.colorSlate', 'Slate'),
    '#3a3f4b': t('bots.new.colorGraphite', 'Graphite'),
    '#1f2126': t('bots.new.colorInk', 'Ink')
  }
  return (
    <div
      role="group"
      aria-label={t('bots.new.pictureColor', 'Background color')}
      className={cn(
        'mt-3 flex flex-wrap items-center justify-center gap-1.5 @min-[280px]:max-w-full',
        isCustom ? 'max-w-38' : 'max-w-32'
      )}
    >
      {BOT_AVATAR_COLORS.map((swatch) => (
        <button
          key={swatch}
          type="button"
          aria-label={names[swatch]}
          aria-pressed={swatch === current}
          style={{ backgroundColor: swatch }}
          onClick={() => onChange(swatch === DEFAULT_BOT_AVATAR_COLOR ? null : swatch)}
          className={cn(
            'size-4 cursor-pointer rounded-full border border-black/10 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:border-white/15',
            swatch === current && 'ring-2 ring-foreground ring-offset-2 ring-offset-popover'
          )}
        />
      ))}
      {isCustom ? (
        <span
          aria-hidden
          style={{ backgroundColor: current }}
          className="size-4 rounded-full border border-black/10 ring-2 ring-foreground ring-offset-2 ring-offset-popover dark:border-white/15"
        />
      ) : null}
      <Tooltip>
        <ColorPicker
          value={current}
          onChange={(next) => onChange(next.toLowerCase())}
          label={t('bots.new.pictureColorCustom', 'Custom color')}
          selected={isCustom}
          trigger={
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={t('bots.new.pictureColorCustom', 'Custom color')}
                className="flex size-4 cursor-pointer items-center justify-center rounded-full border border-border bg-muted text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <Plus className="size-3" />
              </button>
            </TooltipTrigger>
          }
        />
        <TooltipContent side="bottom" sideOffset={4}>
          {t('bots.new.pictureColorCustom', 'Custom color')}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}

function OutfitTile({
  id,
  color,
  outfit,
  label,
  selected,
  side,
  onPick
}: {
  id: BotMascotId
  color: string | null
  outfit: BotAvatarOutfit | null
  label: string
  selected: boolean
  /** Away from the other row, so the label never covers a tile. */
  side: 'top' | 'bottom'
  onPick: () => void
}): React.JSX.Element {
  const look = useBotMascotTileLooks(outfit)(id)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={selected}
          onClick={onPick}
          className={cn(
            'cursor-pointer rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            selected && 'ring-2 ring-foreground ring-offset-2 ring-offset-popover'
          )}
        >
          <BotMascotBitmapTile
            id={id}
            color={color}
            face={look.face}
            outfit={look.outfit}
            className="aspect-square w-full rounded-md"
          />
        </button>
      </TooltipTrigger>
      <TooltipContent side={side} sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

const OUTFIT_GRID_COLUMNS = 5

// Reduced motion skips the accordion's animationend event.
function revealUnanimatedOutfits(node: HTMLDivElement | null): void {
  if (!node || !readPrefersReducedMotion()) {
    return
  }
  requestAnimationFrame(() => {
    if (node.isConnected) {
      node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  })
}

/** What the mascot wears: nothing, then each outfit, shown on the mascot itself. */
function BotPictureOutfitGrid({
  id,
  color,
  outfit,
  names,
  onChange
}: {
  id: BotMascotId
  color: string | null
  outfit: BotAvatarOutfit | null
  names: Record<BotAvatarOutfit, string>
  onChange: (outfit: BotAvatarOutfit | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="group"
      aria-label={t('bots.new.pictureOutfit', 'Outfit')}
      className="mx-auto grid w-full max-w-55 grid-cols-5 gap-2 p-1"
    >
      <OutfitTile
        id={id}
        color={color}
        outfit={null}
        label={t('bots.new.outfitNone', 'No outfit')}
        selected={outfit === null}
        side="top"
        onPick={() => onChange(null)}
      />
      {BOT_AVATAR_OUTFITS.map((worn, index) => (
        <OutfitTile
          key={worn}
          id={id}
          color={color}
          outfit={worn}
          label={names[worn]}
          selected={outfit === worn}
          // "No outfit" fills the first row's first place.
          side={index < OUTFIT_GRID_COLUMNS - 1 ? 'top' : 'bottom'}
          onPick={() => onChange(worn)}
        />
      ))}
    </div>
  )
}

/** The mascot's look under the carousel: the color row, then the outfits while the avatar's outfit
 *  badge has them open. Either half is absent when the host can't store it. */
export function BotPictureLook({
  id,
  color,
  onColorChange,
  outfit,
  onOutfitChange,
  outfitsOpen = false,
  outfitsId
}: {
  id: BotMascotId
  color: string | null
  onColorChange?: (color: string | null) => void
  outfit: BotAvatarOutfit | null
  onOutfitChange?: (outfit: BotAvatarOutfit | null) => void
  outfitsOpen?: boolean
  /** The outfit grid's id, for the badge's aria-controls. */
  outfitsId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const names: Record<BotAvatarOutfit, string> = {
    tie: t('bots.new.outfitTie', 'Tie'),
    detective: t('bots.new.outfitDetective', 'Detective'),
    'hard-hat': t('bots.new.outfitHardHat', 'Hard hat'),
    reviewer: t('bots.new.outfitReviewer', 'Reviewer'),
    'night-shift': t('bots.new.outfitNightShift', 'Night shift'),
    artist: t('bots.new.outfitArtist', 'Artist'),
    scientist: t('bots.new.outfitScientist', 'Scientist'),
    party: t('bots.new.outfitParty', 'Party'),
    security: t('bots.new.outfitSecurity', 'Security')
  }
  return (
    <Collapsible open={outfitsOpen} className="@container flex flex-col items-center">
      {onColorChange ? <BotPictureColors color={color} onChange={onColorChange} /> : null}
      {onOutfitChange ? (
        <CollapsibleContent
          id={outfitsId}
          animation="height"
          className="w-full scroll-mb-2"
          onAnimationEnd={(event) => {
            if (outfitsOpen) {
              event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }
          }}
        >
          <div ref={revealUnanimatedOutfits} className="scroll-mb-2 pt-2">
            <BotPictureOutfitGrid
              id={id}
              color={color}
              outfit={outfit}
              names={names}
              onChange={onOutfitChange}
            />
          </div>
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  )
}

/** The outfit badge on the carousel's current mascot: opens the outfits under the color row. */
export function BotOutfitBadge({
  open,
  controls,
  onOpenChange
}: {
  open: boolean
  controls: string
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('bots.new.pictureOutfit', 'Outfit')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-expanded={open}
          aria-controls={controls}
          onClick={() => onOpenChange(!open)}
          // ←/→ would move the carousel, which can drop this badge while it holds focus.
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.stopPropagation()
            }
          }}
          className={cn(
            'flex size-6 cursor-pointer items-center justify-center rounded-full border border-border bg-popover text-muted-foreground shadow-[0_0_0_2px_var(--floating-surface)] outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50',
            open && 'border-foreground bg-foreground text-popover hover:text-popover'
          )}
        >
          <HangerIcon className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
