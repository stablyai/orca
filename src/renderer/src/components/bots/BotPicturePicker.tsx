import React, { useEffect, useId, useRef, useState } from 'react'
import { ImageUp, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { isMacUserAgent } from '@/app-shell/platform/user-agent-platform'
import { PICKABLE_BOT_MASCOT_IDS, type BotMascotId } from '../../../../shared/bot-avatar'
import type { BotAvatarOutfit } from '../../../../shared/bots/bot-avatar-outfit'
import { BOT_AVATAR_ACCEPT } from './bot-avatar-intake'
import { useBotMascotTileLooks, type BotMascotTileLook } from './bot-mascot-look'
import { BotOutfitBadge, BotPictureLook } from './BotPictureLook'
import { BotPictureIntakeLine } from './BotPictureIntakeLine'
import {
  useBotAvatarIntakeHost,
  useBotAvatarIntakeState,
  type BotAvatarIntake
} from './use-bot-avatar-intake'
import { BotPictureCarousel, type BotPictureFace } from './BotPictureCarousel'
import {
  GenerateField,
  GenerateFaceTile,
  useGenerateFace,
  type GenerateFace,
  type GenerateFaceDraft
} from './AvatarGenerateFace'
import { BotPictureRowFold } from './BotPictureRowFold'
import {
  avatarGenerationApi,
  readAvatarCapability,
  refreshAvatarCapability
} from './avatar-generation-capability-store'
import { CUSTOM_FACE, pictureFaceOrder, type PictureFaceKey } from './bot-picture-face-order'

/** For the popover's content around a picker: outlined while a picture is dragged over it. */
export const BOT_PICTURE_DROP_OUTLINE =
  'rounded-md in-data-[bot-picture-drop]:ring-[1.5px] in-data-[bot-picture-drop]:ring-foreground/35 in-data-[bot-picture-drop]:ring-inset'

/** Which picture is chosen: a mascot by its place in PICKABLE_BOT_MASCOT_IDS, or the custom one. */
export type BotPictureValue = { kind: 'mascot'; index: number } | { kind: 'custom' }

/** A picture that is not a mascot (an upload, or an older emoji), shown just after mascot `after` (-1: first). */
export type BotPictureCustom = {
  src: string | null
  fallback: string
  after: number
  description: string
  /** A mascot the carousel no longer offers: drawn and dressed as that mascot. */
  mascot?: BotMascotId
}

// A mascot from its bitmap with the outfit's art over it.
function mascotFace(
  key: BotMascotId,
  look: BotMascotTileLook,
  color: string | null
): BotPictureFace {
  return {
    key,
    src: null,
    outfit: look.outfit,
    fallback: '',
    mascot: { id: key, color, face: look.face }
  }
}

/** The mascot a value stands on; a custom picture stands on the mascot before it. */
export function pictureMascotIndex(
  value: BotPictureValue,
  custom: BotPictureCustom | null
): number {
  return value.kind === 'mascot' ? value.index : Math.max(0, custom?.after ?? 0)
}

/** Whether the color and outfit apply: a mascot does, and so does a retired one; an image does not. */
export function pictureTakesLook(value: BotPictureValue, custom: BotPictureCustom | null): boolean {
  return value.kind === 'mascot' || custom === null || Boolean(custom.mascot)
}

/** A bot's picture: a carousel of the mascots (plus any custom picture); upload, paste, drop or
 *  generate your own. */
export function BotPicturePicker({
  value,
  custom,
  onChange,
  onUpload,
  onUndo,
  color = null,
  onColorChange,
  outfit = null,
  onOutfitChange,
  descriptionDraft,
  intake: sharedIntake,
  footer,
  generate: sharedFace,
  onIntakeStart,
  onOpenSignIn,
  onDone
}: {
  value: BotPictureValue
  custom: BotPictureCustom | null
  onChange: (value: BotPictureValue) => void
  /** A square 512 px PNG, base64, and where it goes, as `BotPictureCustom.after`. */
  onUpload: (png: string, after: number) => void
  /** Where a new picture saves at once: puts the previous one back. */
  onUndo?: () => void
  color?: string | null
  /** Shows the color swatches under a mascot. */
  onColorChange?: (color: string | null) => void
  /** What the mascot wears; null is nothing. */
  outfit?: BotAvatarOutfit | null
  /** Shows the outfits under a mascot. */
  onOutfitChange?: (outfit: BotAvatarOutfit | null) => void
  descriptionDraft?: GenerateFaceDraft
  /** An intake that outlives this picker (New bot's picture button), so a decode survives the popover
   *  closing and one order holds across both surfaces; its owner places the picture. */
  intake?: BotAvatarIntake
  /** Drawn under the picker, told whether the description field is open. */
  footer?: (generating: boolean) => React.ReactNode
  /** A Generate face that outlives this picker, so a run goes on with the popover closed; its owner
   *  places the picture made. */
  generate?: GenerateFace
  /** A picture starts being taken in by this picker's own intake; see useBotAvatarIntakeState's onTake. */
  onIntakeStart?: () => () => void
  /** Closes the host popover or dialog before navigating to Settings › Accounts for sign-in. */
  onOpenSignIn?: (open: () => void) => void
  /** The current picture was clicked to pick it: closes the host popover. */
  onDone?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const rootRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const generateRef = useRef<HTMLButtonElement>(null)
  const carouselRef = useRef<HTMLDivElement>(null)
  const showingCustom = value.kind === 'custom' && custom !== null
  const mascotIndex = pictureMascotIndex(value, custom)
  // The description field shows in the swatches' place. Reopened while a run goes on, or after it
  // failed, the picker opens with it.
  const [generating, setGenerating] = useState(
    () => sharedFace?.run.kind === 'running' || sharedFace?.run.kind === 'error'
  )
  // A run's progress stays on the current face with the field closed, until a picture is taken in.
  const [showRun, setShowRun] = useState(generating)
  const ownIntake = useBotAvatarIntakeState({
    // A new picture replaces the custom one in place, or lands beside the mascot shown.
    onPicture: (png) => {
      setGenerating(false)
      onUpload(png, showingCustom ? custom.after : mascotIndex)
    },
    undoable: onUndo !== undefined,
    onTake: onIntakeStart
  })
  const intake = sharedIntake ?? ownIntake
  const outlinePicker = useBotAvatarIntakeHost(rootRef, intake)
  // Desktop only: a paired web or phone client has no local agents to run.
  const withGenerate = avatarGenerationApi() !== null
  // Reopening the popover after signing in (or when the shared face stayed mounted) picks up ready agents.
  useEffect(() => {
    if (readAvatarCapability()?.some((entry) => entry.status === 'signed-out')) {
      refreshAvatarCapability()
    }
  }, [])
  const order = pictureFaceOrder(custom ? custom.after : null)
  const currentKey: PictureFaceKey = showingCustom
    ? CUSTOM_FACE
    : (PICKABLE_BOT_MASCOT_IDS[mascotIndex] ?? PICKABLE_BOT_MASCOT_IDS[0])
  const lookOf = useBotMascotTileLooks(outfit, 'large')
  // The description field mounts the first time it opens, not with every open, and stays for the
  // fold back.
  const [seenGenerate, setSeenGenerate] = useState(generating)
  if (generating && !seenGenerate) {
    setSeenGenerate(true)
  }
  // The intake turn a generated picture holds: one taken after it was asked for wins, in any order and
  // even within one render, since the turn is checked when the picture arrives, not from React state.
  const generateTurn = useRef<(() => boolean) | null>(null)
  const ownFace = useGenerateFace(
    (made) => {
      const ownTurn = generateTurn.current?.() ?? true
      // Applied unless a picture was taken since it was asked for.
      if (ownTurn) {
        onUpload(made.png, -1)
      }
    },
    () => {
      generateTurn.current = intake.claim()
    },
    { draft: descriptionDraft }
  )
  const face = sharedFace ?? ownFace
  // A run in progress shows on the current face.
  const running = showRun && face.run.kind === 'running'
  const faces: BotPictureFace[] = order.map((key) =>
    running && key === currentKey
      ? {
          key,
          label: t('bots.avatar.generate.face', 'Generate a picture'),
          render: () => <GenerateFaceTile face={face} />
        }
      : key === CUSTOM_FACE
        ? custom?.mascot
          ? { ...mascotFace(custom.mascot, lookOf(custom.mascot), color), key }
          : { key, src: custom?.src ?? null, fallback: custom?.fallback ?? '' }
        : mascotFace(key, lookOf(key), color)
  )
  // Every picture an intake takes, shared or not and even the same image again, closes the field.
  const [seenTaken, setSeenTaken] = useState(intake.taken)
  if (intake.taken !== seenTaken) {
    setSeenTaken(intake.taken)
    setGenerating(false)
    setShowRun(false)
  }
  const { line } = intake
  const dropping = line.kind === 'drop'
  const outfitsId = useId()
  const [outfitsOpen, setOutfitsOpen] = useState(false)
  const dressable =
    Boolean(onOutfitChange) && !generating && !running && pictureTakesLook(value, custom)
  const select = (key: PictureFaceKey | undefined): void => {
    // Choosing a picture is the newest action, so one still being read is dropped.
    if (key !== undefined || line.kind === 'error') {
      intake.dismiss()
    }
    if (key === CUSTOM_FACE) {
      onChange({ kind: 'custom' })
    } else if (key) {
      onChange({ kind: 'mascot', index: PICKABLE_BOT_MASCOT_IDS.indexOf(key) })
    }
  }
  const uploadLine = (
    <BotPictureIntakeLine
      line={line}
      onUndo={() => {
        intake.dismiss()
        // An undo isn't an intake turn, so a run still going is stopped here instead.
        if (face.run.kind === 'running') {
          face.cancel()
        }
        onUndo?.()
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="disclosure"
            size="sm"
            onClick={() => fileRef.current?.click()}
          >
            <ImageUp className="size-3.5" />
            {t('bots.new.upload', 'Upload')}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {t('bots.new.pasteHint', 'Paste an image with {{shortcut}}', {
            shortcut: isMacUserAgent() ? '⌘V' : 'Ctrl+V'
          })}
        </TooltipContent>
      </Tooltip>
      {withGenerate ? (
        <Button
          type="button"
          variant="disclosure"
          size="sm"
          ref={generateRef}
          aria-pressed={generating}
          onClick={() => {
            setGenerating(!generating)
            if (!generating) {
              setShowRun(true)
              face.focusField()
            }
          }}
        >
          <Sparkles className="size-3.5 text-ai-action-accent" />
          {t('bots.avatar.generate.button', 'Generate')}
        </Button>
      ) : null}
    </BotPictureIntakeLine>
  )
  return (
    // Once one label has shown, moving to the next tile, arrow or swatch shows its label at once.
    <TooltipProvider skipDelayDuration={300}>
      <div
        ref={rootRef}
        data-dropping={(dropping && outlinePicker) || undefined}
        className="relative before:pointer-events-none before:absolute before:-inset-x-2.5 before:-top-2.5 before:-bottom-1.5 before:hidden before:rounded-[14px] before:border-[1.5px] before:border-dashed before:border-foreground/35 data-dropping:before:block"
      >
        <BotPictureCarousel
          ref={carouselRef}
          faces={faces}
          index={Math.max(0, order.indexOf(currentKey))}
          dropping={dropping}
          description={
            generating || running
              ? t('bots.avatar.generate.face', 'Generate a picture')
              : showingCustom
                ? custom.description
                : t('bots.new.pictureMascot', 'Mascot {{n}} of {{total}}', {
                    n: mascotIndex + 1,
                    total: PICKABLE_BOT_MASCOT_IDS.length
                  })
          }
          badge={
            dressable && !dropping ? (
              <BotOutfitBadge
                open={outfitsOpen}
                controls={outfitsId}
                onOpenChange={setOutfitsOpen}
              />
            ) : null
          }
          onIndexChange={(index) => select(order[index])}
          onPick={
            onDone &&
            (() => {
              // Picked as shown, so a picture still being read can't replace it after the close.
              intake.dismiss()
              onDone()
            })
          }
        />
        {/* The description field takes the swatches' place; the rows cross-fade. They stay folded
            under a run's progress, as a color picked there would drop its picture. */}
        <BotPictureRowFold open={!generating && !running}>
          {onColorChange || onOutfitChange ? (
            <BotPictureRowFold open={pictureTakesLook(value, custom)}>
              <BotPictureLook
                id={
                  (showingCustom ? custom.mascot : undefined) ??
                  PICKABLE_BOT_MASCOT_IDS[mascotIndex] ??
                  PICKABLE_BOT_MASCOT_IDS[0]
                }
                color={color}
                onColorChange={onColorChange}
                outfit={outfit}
                onOutfitChange={onOutfitChange}
                outfitsOpen={outfitsOpen}
                outfitsId={outfitsId}
              />
            </BotPictureRowFold>
          ) : null}
        </BotPictureRowFold>
        {seenGenerate ? (
          <BotPictureRowFold open={generating}>
            <GenerateField
              face={face}
              onClose={() => {
                setGenerating(false)
                // The line may show a status in the Generate button's place.
                const back = generateRef.current ?? carouselRef.current
                back?.focus()
              }}
              onOpenSignIn={onOpenSignIn}
            />
          </BotPictureRowFold>
        ) : null}
        {uploadLine}
        <input
          ref={fileRef}
          type="file"
          accept={BOT_AVATAR_ACCEPT}
          className="hidden"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) {
              intake.take(file)
            }
          }}
        />
      </div>
      {footer?.(generating)}
    </TooltipProvider>
  )
}
