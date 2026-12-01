// Generate in the bot picture picker: the one-line description field that takes the colors' place, the
// lines and Try again / Use under it, and the run's progress or result on the picture slot.
import React, { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey } from '@/lib/bot-hosts'
import { cn } from '@/lib/class-names'
import { MAX_AVATAR_DESCRIPTION_CHARS } from '../../../../shared/avatar-generation/avatar-generation-contract'
import { AgentMenu } from './AvatarGenerateAgentMenu'
import {
  AgentCheckStatus,
  FieldNoteLine,
  GeneratorLine,
  sameNote,
  type FieldNote,
  type GeneratorState
} from './AvatarGenerateFieldNote'
import { subscribeBotPictureEvents } from './bot-picture-ops'
import { BotPictureRowFold, ROW_FOLD_MS } from './BotPictureRowFold'
import { useAvatarGeneration } from './use-avatar-generation'
import type { AvatarGenerationOptions, GeneratedAvatar } from './use-avatar-generation'

const TILE = 'size-28 rounded-xl'

export type GenerateFaceDraft = { value: string; onChange: (value: string) => void }

/**
 * Generate's state, kept by the picker's host so a run goes on with the popover closed. The picture
 * made waits on the slot until Use. `onResult` says whether it may still show: false when a picture
 * taken in since asked for it. `onStart` runs as a picture is asked for (once the description passes
 * its checks), so a picture taken earlier and still being read can't replace it.
 */
export function useGenerateFace(
  onResult: (result: GeneratedAvatar) => boolean,
  onStart?: () => void,
  options: AvatarGenerationOptions & { draft?: GenerateFaceDraft } = {}
) {
  // Dropped: a picture taken in since, Use, or a new description.
  const [superseded, setSuperseded] = useState(false)
  const generation = useAvatarGeneration(
    (made) => {
      setSuperseded(!onResult(made))
    },
    onStart,
    options
  )
  const target = options.owner?.()
  const ownerKey =
    target?.kind === 'bot' ? botRefKey(target.bot) : (target?.key ?? generation.choiceKey)
  const onExternalChoice = useEffectEvent(() => {
    setSuperseded(true)
    generation.clearError()
  })
  useEffect(
    () =>
      subscribeBotPictureEvents((event) => {
        if (event.kind === 'choice' && event.key === ownerKey) {
          onExternalChoice()
        }
      }),
    [ownerKey]
  )
  const made = generation.result && !superseded ? generation.result : null
  const [ownDescription, setOwnDescription] = useState('')
  const description = options.draft?.value ?? ownDescription
  const setDescription = options.draft?.onChange ?? setOwnDescription
  // Generate asked for with no signed-in agent: the line saying why takes focus.
  const [nudge, setNudge] = useState(0)
  // Bumped to move focus into the field.
  const [focus, setFocus] = useState(0)
  return {
    ...generation,
    ownerKey,
    /** The picture just made, waiting for Use. */
    made,
    /** Drops the picture made; safe to call while rendering. */
    supersede: () => setSuperseded(true),
    /** Cancels any active run, drops any waiting preview, and clears any error. */
    dismiss: () => {
      generation.cancel()
      setSuperseded(true)
      generation.clearError()
    },
    description,
    setDescription: (next: string) => {
      setDescription(next)
      generation.clearError()
      setSuperseded(true)
    },
    nudge,
    /** Generate with no signed-in agent: points at the line that says why instead of doing nothing. */
    nudgeSetup: () => setNudge((now) => now + 1),
    focus,
    focusField: () => setFocus((now) => now + 1),
    /** Asks for a picture, dropping the one made before; nothing happens without a ready agent. */
    generate: () => {
      if (!generation.agentReady || !description.trim()) {
        return
      }
      setSuperseded(true)
      generation.generate(description)
    },
    /** As if just mounted: a run still going is released, and the description cleared. */
    reset: () => {
      generation.reset()
      setSuperseded(false)
      setDescription('')
    }
  }
}

export type GenerateFace = ReturnType<typeof useGenerateFace>

/** Esc steps one level per press while Generate is open: running -> Stop; preview -> discard (prompt kept);
 *  typing/stopped/failed -> back to colors; colors -> popover closes natively. */
export function useGenerateEscape(
  rootRef: React.RefObject<HTMLElement | null>,
  open: boolean,
  face: GenerateFace,
  onClose: () => void
): void {
  const step = useEffectEvent(() => {
    if (face.run.kind === 'running') {
      face.cancel()
      face.focusField()
    } else if (face.made !== null) {
      face.supersede()
      face.focusField()
    } else {
      onClose()
    }
  })
  useEffect(() => {
    if (!open) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') {
        return
      }
      const root = rootRef.current
      if (!root || !(event.target instanceof Node) || !root.contains(event.target)) {
        return
      }
      if (event.isComposing || event.keyCode === 229) {
        event.stopPropagation()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      step()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, rootRef])
}

/** On the picture slot while Generate runs (hover to cancel) or its picture waits for Use. */
export function GenerateSlotTile({ face }: { face: GenerateFace }): React.JSX.Element | null {
  const t = useTranslate()
  if (face.run.kind === 'running') {
    // Hover or focus swaps the spinner for an X and the word for Cancel, in the same spot.
    const AT_REST = 'group-hover/edit:hidden group-focus-visible/edit:hidden'
    const ON_HOVER = 'hidden group-hover/edit:inline group-focus-visible/edit:inline'
    return (
      <button
        type="button"
        aria-label={t('bots.avatar.generate.cancelRunning', 'Cancel generating')}
        onClick={() => {
          face.cancel()
          face.focusField()
        }}
        className={cn(
          TILE,
          'group/edit relative block overflow-hidden outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
        )}
      >
        <span
          role="status"
          className={cn(
            TILE,
            'flex flex-col items-center justify-center gap-1.5 border-[1.5px] border-dashed border-foreground/40 bg-muted text-xs text-foreground'
          )}
        >
          <span className="flex size-6 items-center justify-center">
            <LoadingSpinner className={cn('size-6', AT_REST)} />
            <X className={cn('size-6', ON_HOVER)} strokeWidth={1.75} />
          </span>
          <span className={AT_REST}>{t('bots.avatar.generate.generating', 'Generating…')}</span>
          <span className={ON_HOVER}>{t('bots.avatar.generate.cancel', 'Cancel')}</span>
        </span>
      </button>
    )
  }
  return face.made ? (
    <img
      src={`data:image/png;base64,${face.made.png}`}
      alt={face.made.description}
      className={cn(TILE, 'object-cover')}
    />
  ) : null
}

function DescriptionField({ face }: { face: GenerateFace }): React.JSX.Element {
  const t = useTranslate()
  const ref = useRef<HTMLInputElement>(null)
  const running = face.run.kind === 'running'
  useEffect(() => {
    const box = ref.current
    if (face.focus === 0 || !box) {
      return
    }
    // The field may still be folding open; it takes focus without scrolling the dialog.
    box.focus({ preventScroll: true })
    box.setSelectionRange(box.value.length, box.value.length)
  }, [face.focus])
  const sendable = face.description.trim().length > 0 && !running
  const ready = sendable && face.agentReady
  // No signed-in agent (still checking, none found, or signed out) leaves the field open for a draft;
  // sending it points at the line that says why.
  const blocked = sendable && !face.agentReady
  const send = (): void => {
    if (ready) {
      // The button goes while the run does, which would drop its focus and, inside a dialog, let the
      // dialog take focus and close the picker; the field keeps it (read-only, Esc cancels).
      ref.current?.focus({ preventScroll: true })
      face.generate()
    } else if (blocked) {
      face.nudgeSetup()
    }
  }
  const multiAgent = face.agent !== null && face.agents.length > 1
  return (
    <div
      className={cn(
        'flex h-8 items-center gap-1 rounded-md border border-input bg-background pr-[3px] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30',
        // The text starts 10px in, where the lines under the field start.
        multiAgent ? 'pl-[3px]' : 'pl-2.5'
      )}
    >
      {multiAgent ? <AgentMenu face={face} disabled={running} /> : null}
      <input
        ref={ref}
        value={face.description}
        // Read-only, not disabled, so focus stays and Esc can cancel.
        readOnly={running}
        maxLength={MAX_AVATAR_DESCRIPTION_CHARS}
        placeholder={t('bots.avatar.generate.placeholder', "Describe your bot's look…")}
        aria-label={t('bots.avatar.generate.describe', 'Picture description')}
        onChange={(event) => face.setDescription(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault()
            send()
          }
        }}
        className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground read-only:text-muted-foreground"
      />
      {running || face.made ? null : (
        <Button
          type="button"
          size="icon-xs"
          disabled={!ready && !blocked}
          // Looks unavailable, but a press still points at why.
          aria-disabled={blocked || undefined}
          aria-label={t('bots.avatar.generate.send', 'Generate picture')}
          onClick={send}
        >
          <ArrowUp />
        </Button>
      )}
    </div>
  )
}

/**
 * What takes the colors' place while Generate is open: the description field, then one line under it
 * (no agent yet, or why the last run made no picture), or Try again / Use for the picture made.
 */
export function GenerateField({
  face,
  onUse
}: {
  face: GenerateFace
  onUse: (made: GeneratedAvatar) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { run } = face
  const running = run.kind === 'running'
  // An agent found signed out since (a check, or a run that found its agent gone) shows the sign-in note
  // with Check again in place of any older error, whose Retry couldn't run.
  const signedOut =
    (run.kind === 'idle' || run.kind === 'error') && face.agent !== null && !face.agentReady
  const note: FieldNote | null = signedOut
    ? { failure: 'signed-out', agent: face.agent }
    : run.kind === 'error'
      ? { failure: run.failure, agent: run.agent ?? face.agent }
      : null
  // Without an agent to run, the line says why: still checking, or none on this computer.
  const generator: GeneratorState | null =
    face.agent !== null ? null : face.checking ? 'checking' : 'none'
  // The last note stays while its row folds away, so the row shrinks instead of vanishing.
  const [lastNote, setLastNote] = useState<FieldNote | null>(note)
  if (note && !sameNote(note, lastNote)) {
    setLastNote(note)
  }
  const shownNote = note ?? lastNote
  const [lastGenerator, setLastGenerator] = useState<GeneratorState | null>(generator)
  if (generator && generator !== lastGenerator) {
    setLastGenerator(generator)
  }
  const shownGenerator = generator ?? lastGenerator
  // Once its row has folded shut, the line goes, so a check's spinner doesn't stay mounted in it.
  const generatorGone = generator === null && lastGenerator !== null
  useEffect(() => {
    if (!generatorGone) {
      return
    }
    // Timed from the fold's first frame, not its commit: a renderer that stalls before painting still
    // plays the fold before the line goes.
    let timer: ReturnType<typeof setTimeout> | undefined
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setLastGenerator(null), ROW_FOLD_MS)
    })
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [generatorGone])
  // The last action row stays while Stop or Try again / Use fold away.
  const [lastMade, setLastMade] = useState<GeneratedAvatar | null>(face.made)
  if (face.made && face.made !== lastMade) {
    setLastMade(face.made)
  }
  const actionRow = running ? 'running' : face.made ? 'made' : null
  const [lastActionRow, setLastActionRow] = useState<'running' | 'made' | null>(actionRow)
  if (actionRow && actionRow !== lastActionRow) {
    setLastActionRow(actionRow)
  }
  const shownActionRow = actionRow ?? lastActionRow
  // Folding makes a row inert, which drops focus from inside it: Check again as a check finds an agent,
  // Stop as a run stops, or Try again as it starts a run. Inside a dialog its focus trap would then pull
  // focus out and close the picker, so focus moves to the field before the browser drops it.
  const rootRef = useRef<HTMLDivElement>(null)
  const lineShown = generator !== null ? 'generator' : note !== null ? 'note' : actionRow
  useLayoutEffect(() => {
    const root = rootRef.current
    const active = document.activeElement
    if (!root || !(active instanceof HTMLElement) || !root.contains(active)) {
      return
    }
    if (active.closest('[inert]')) {
      ;(root.querySelector('input') ?? root).focus({ preventScroll: true })
    }
  }, [lineShown])
  return (
    <div ref={rootRef} tabIndex={-1} className="outline-none">
      <AgentCheckStatus checking={face.checking} agent={face.agent} ready={face.agentReady} />
      <DescriptionField face={face} />
      <BotPictureRowFold open={generator !== null}>
        {shownGenerator ? (
          <GeneratorLine state={shownGenerator} nudge={face.nudge} onRecheck={face.recheck} />
        ) : null}
      </BotPictureRowFold>
      <BotPictureRowFold open={note !== null && generator === null}>
        {shownNote ? (
          <FieldNoteLine
            note={shownNote}
            nudge={face.nudge}
            checking={face.checking}
            onRecheck={face.recheck}
            onRetry={face.generate}
          />
        ) : null}
      </BotPictureRowFold>
      {/* Stop sits where Try again / Use go; a picture made stays usable whatever a later check finds. */}
      <BotPictureRowFold open={actionRow !== null}>
        {/* Ends at the field's right edge; with the actions folded away, it keeps the card's 16px below. */}
        <div className="flex justify-end gap-1.5 pt-2 pb-2">
          {shownActionRow === 'running' ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                face.cancel()
                face.focusField()
              }}
            >
              {t('bots.avatar.generate.stop', 'Stop')}
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={!face.agentReady}
                onClick={face.generate}
              >
                {t('bots.avatar.generate.tryAgain', 'Try again')}
              </Button>
              <Button
                type="button"
                size="xs"
                onClick={() => {
                  if (lastMade) {
                    onUse(lastMade)
                  }
                }}
              >
                {t('bots.avatar.generate.use', 'Use')}
              </Button>
            </>
          )}
        </div>
      </BotPictureRowFold>
    </div>
  )
}
