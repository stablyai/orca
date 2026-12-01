import React, { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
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
  GenerateSlotTile,
  useGenerateEscape,
  useGenerateFace,
  type GenerateFace,
  type GenerateFaceDraft
} from './AvatarGenerateFace'
import { BotPictureRowFold } from './BotPictureRowFold'
import { avatarGenerationApi } from './avatar-generation-capability-store'
import { subscribeBotPictureEvents } from './bot-picture-ops'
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

/** A bot's picture: a carousel of the mascots (plus any custom picture); upload, paste or drop your own,
 *  or describe one for a local agent to generate. */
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
  onIntakeStart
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
  /** Drawn under the picker, told whether Generate is open. */
  footer?: (generating: boolean) => React.ReactNode
  /** Generate's state, kept above this picker so its prompt draft survives closing the popover;
   *  closing cancels any active run and discards any waiting preview. */
  generate?: GenerateFace
  /** A picture starts being taken in by this picker's own intake; see useBotAvatarIntakeState's onTake. */
  onIntakeStart?: () => () => void
}): React.JSX.Element {
  const t = useTranslate()
  const rootRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const generateRef = useRef<HTMLButtonElement>(null)
  const generateId = useId()
  const showingCustom = value.kind === 'custom' && custom !== null
  const mascotIndex = pictureMascotIndex(value, custom)
  // Always opens on the bot's saved picture; closing cancels any run and discards any preview.
  const [generateOpen, setGenerateOpen] = useState(false)
  const ownIntake = useBotAvatarIntakeState({
    // A new picture replaces the custom one in place, or lands beside the mascot shown.
    onPicture: (png) => onUpload(png, showingCustom ? custom.after : mascotIndex),
    undoable: onUndo !== undefined,
    onTake: onIntakeStart
  })
  const intake = sharedIntake ?? ownIntake
  const outlinePicker = useBotAvatarIntakeHost(rootRef, intake)
  // Read once, at mount. Every desktop picker has Generate, so it never vanishes while a check is out
  // or none is found; its field says which.
  const [withGenerate] = useState(() => avatarGenerationApi() !== null)
  const order = pictureFaceOrder(custom ? custom.after : null)
  const currentKey: PictureFaceKey = showingCustom
    ? CUSTOM_FACE
    : (PICKABLE_BOT_MASCOT_IDS[mascotIndex] ?? PICKABLE_BOT_MASCOT_IDS[0])
  const lookOf = useBotMascotTileLooks(outfit, 'large')
  // The field mounts the first time Generate opens, not with every open, and stays for the fold back.
  const [seenGenerate, setSeenGenerate] = useState(generateOpen)
  if (generateOpen && !seenGenerate) {
    setSeenGenerate(true)
  }
  // The intake turn a generated picture holds: one taken after it was asked for wins, in any order and
  // even within one render, since the turn is checked when the picture arrives, not from React state.
  const generateTurn = useRef<(() => boolean) | null>(null)
  const ownFace = useGenerateFace(
    () => generateTurn.current?.() ?? true,
    () => {
      generateTurn.current = intake.claim()
    },
    { draft: descriptionDraft }
  )
  const face = sharedFace ?? ownFace
  const running = face.run.kind === 'running'
  // The picture slot shows the run's progress, then the picture made until Use, Try again or Esc.
  const onSlot = generateOpen && (running || face.made !== null)
  const faces: BotPictureFace[] = order.map((key) =>
    onSlot && key === currentKey
      ? {
          key,
          label: t('bots.avatar.generate.face', 'Generate a picture'),
          render: () => <GenerateSlotTile face={face} />
        }
      : key === CUSTOM_FACE
        ? custom?.mascot
          ? { ...mascotFace(custom.mascot, lookOf(custom.mascot), color), key }
          : { key, src: custom?.src ?? null, fallback: custom?.fallback ?? '' }
        : mascotFace(key, lookOf(key), color)
  )
  const closeGenerate = (): void => {
    setGenerateOpen(false)
    face.dismiss()
  }
  // Every picture an intake takes, shared or not and even the same image again (Use's included), is
  // the newest choice: Generate closes, and a picture it made is dropped. A run still going keeps its
  // turn check, so its picture is dropped as it lands.
  const [seenTaken, setSeenTaken] = useState(intake.taken)
  if (intake.taken !== seenTaken) {
    setSeenTaken(intake.taken)
    setGenerateOpen(false)
  }
  const latestFace = useRef(face)
  useEffect(() => {
    latestFace.current = face
  })
  const takenAtMount = useRef(intake.taken)
  useEffect(() => {
    if (intake.taken !== takenAtMount.current) {
      latestFace.current.dismiss()
    }
  }, [intake.taken])
  // Any replacement choice for this owner (e.g. paste in Settings) cancels any run and leaves Generate mode.
  const onOwnerChoice = useEffectEvent(() => {
    setGenerateOpen(false)
    latestFace.current.dismiss()
  })
  useEffect(
    () =>
      subscribeBotPictureEvents((event) => {
        if (event.kind === 'choice' && event.key === face.ownerKey) {
          onOwnerChoice()
        }
      }),
    [face.ownerKey]
  )
  useGenerateEscape(rootRef, generateOpen, face, closeGenerate)
  // Closing Generate makes its rows inert, which drops focus from inside them (Esc in the field, Use).
  // Inside a dialog its focus trap would then pull focus out and close the picker, so focus moves to
  // Generate, or the carousel, before the browser drops it.
  useLayoutEffect(() => {
    const root = rootRef.current
    const active = document.activeElement
    if (generateOpen || !root || !(active instanceof HTMLElement) || !root.contains(active)) {
      return
    }
    if (active.closest('[inert]')) {
      const generateButton = generateRef.current
      const target =
        generateButton && !generateButton.closest('[inert]')
          ? generateButton
          : root.querySelector<HTMLElement>('[aria-roledescription="carousel"]')
      target?.focus({ preventScroll: true })
    }
  }, [generateOpen])
  // A run ending swaps the slot's Cancel and the field's stop button for the picture or the send button,
  // and an agent found not ready disables Try again; either drops focus, which goes to the field.
  const focusInside = useRef(false)
  const made = face.made
  const agentReady = face.agentReady
  useLayoutEffect(() => {
    const active = document.activeElement
    if (generateOpen && focusInside.current && (active === null || active === document.body)) {
      latestFace.current.focusField()
    }
  }, [generateOpen, running, made, agentReady])
  const { line } = intake
  const dropping = line.kind === 'drop'
  const outfitsId = useId()
  const [outfitsOpen, setOutfitsOpen] = useState(false)
  const dressable = Boolean(onOutfitChange) && !generateOpen && pictureTakesLook(value, custom)
  const select = (key: PictureFaceKey | undefined): void => {
    // Choosing a picture is the newest action, so one still being read or generated is dropped.
    if (key !== undefined || line.kind === 'error') {
      intake.dismiss()
    }
    if (key !== undefined && generateOpen) {
      closeGenerate()
    }
    if (key === CUSTOM_FACE) {
      onChange({ kind: 'custom' })
    } else if (key) {
      onChange({ kind: 'mascot', index: PICKABLE_BOT_MASCOT_IDS.indexOf(key) })
    }
  }
  const pasteHint = t('bots.new.pasteHint', 'Paste an image with {{shortcut}}', {
    shortcut: isMacUserAgent() ? '⌘V' : 'Ctrl+V'
  })
  return (
    // Once one label has shown, moving to the next tile, arrow or swatch shows its label at once.
    <TooltipProvider skipDelayDuration={300}>
      <div
        ref={rootRef}
        data-dropping={(dropping && outlinePicker) || undefined}
        onFocus={() => {
          focusInside.current = true
        }}
        onBlur={(event) => {
          // A removed button blurs to nothing; only focus moving elsewhere counts as leaving.
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
            focusInside.current = false
          }
        }}
        className="relative before:pointer-events-none before:absolute before:-inset-x-2.5 before:-top-2.5 before:-bottom-1.5 before:hidden before:rounded-[14px] before:border-[1.5px] before:border-dashed before:border-foreground/35 data-dropping:before:block"
      >
        <BotPictureCarousel
          faces={faces}
          index={Math.max(0, order.indexOf(currentKey))}
          dropping={dropping}
          locked={onSlot}
          description={
            onSlot && running
              ? t('bots.avatar.generate.generating', 'Generating…')
              : onSlot && face.made
                ? t(
                    'bots.avatar.generate.previewReady',
                    'Generated picture ready: {{description}}',
                    { description: face.made.description }
                  )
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
        />
        {/* Generate's field takes the colors' place; the rows cross-fade. */}
        {onColorChange || onOutfitChange ? (
          <BotPictureRowFold open={!generateOpen && pictureTakesLook(value, custom)}>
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
        {withGenerate ? (
          <BotPictureRowFold id={generateId} open={generateOpen} className="pt-2">
            {seenGenerate ? (
              <GenerateField face={face} onUse={(made) => intake.place(made.png)} />
            ) : null}
          </BotPictureRowFold>
        ) : null}
        {/* Stop or Try again / Use stand in for the actions; Undo and errors always show. */}
        <BotPictureRowFold
          open={line.kind !== 'hint' || !(generateOpen && (running || face.made !== null))}
        >
          <BotPictureIntakeLine
            line={line}
            onUndo={() => {
              intake.dismiss()
              face.supersede()
              // An undo isn't an intake turn, so a run still going is stopped here instead.
              if (running) {
                face.cancel()
              }
              onUndo?.()
            }}
          >
            <span className="flex items-center gap-1.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="xs"
                    onClick={() => fileRef.current?.click()}
                  >
                    <ImageUp />
                    {t('bots.avatar.upload', 'Upload')}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={4}>
                  {pasteHint}
                </TooltipContent>
              </Tooltip>
              {withGenerate ? (
                <Button
                  ref={generateRef}
                  type="button"
                  // Filled while its field is open.
                  variant="ghost-muted-disclosure"
                  size="xs"
                  aria-expanded={generateOpen}
                  aria-controls={generateId}
                  onClick={() => {
                    if (generateOpen) {
                      closeGenerate()
                      return
                    }
                    setGenerateOpen(true)
                    face.focusField()
                  }}
                >
                  <Sparkles className="text-ai-action-accent" />
                  {t('bots.avatar.generate.button', 'Generate')}
                </Button>
              ) : null}
            </span>
          </BotPictureIntakeLine>
        </BotPictureRowFold>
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
      {footer?.(generateOpen)}
    </TooltipProvider>
  )
}
