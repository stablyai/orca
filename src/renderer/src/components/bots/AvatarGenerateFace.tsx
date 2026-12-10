// The run's progress on the carousel's current face, and the description field that takes the
// swatch row's place under it.
import React, { useEffect, useRef, useState } from 'react'
import { ArrowUp, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  MAX_AVATAR_DESCRIPTION_CHARS,
  type AvatarImageAgent
} from '../../../../shared/avatar-generation/avatar-generation-contract'
import {
  AvatarGenerateAgentMenu,
  FieldNoteLine,
  openAvatarAgentSignInSettings,
  sameNote,
  type FieldNote
} from './AvatarGenerateFieldNote'
import { BotPictureRowFold } from './BotPictureRowFold'
import { useAvatarCapability } from './avatar-generation-capability-store'
import { useAvatarGeneration } from './use-avatar-generation'
import type { GeneratedAvatar, GenerateFaceOptions } from './use-avatar-generation'

const TILE = 'size-28 rounded-xl'

export type GenerateFaceDraft = { value: string; onChange: (value: string) => void }

/**
 * Generate's state, shared by the progress tile and the description field. `onStart` runs as a
 * picture is asked for (once the description passes its checks), so a picture taken earlier and
 * still being read can't replace it.
 *
 * A host above the popover (New bot, Import, a bot's picture button) keeps the face, so a run goes on
 * with the popover closed: `background`. Its other options: see useAvatarGeneration.
 */
export function useGenerateFace(
  /** `apply`: see AvatarRequestHost. */
  onResult: (result: GeneratedAvatar, apply: boolean) => void,
  onStart?: () => void,
  options: GenerateFaceOptions & { draft?: GenerateFaceDraft } = {}
) {
  const generation = useAvatarGeneration(onResult, onStart, options)
  const [ownDescription, setOwnDescription] = useState('')
  const description = options.draft?.value ?? ownDescription
  const setDescription = options.draft?.onChange ?? setOwnDescription
  // Bumped to move focus into the field.
  const [focus, setFocus] = useState(0)
  return {
    ...generation,
    /** The run goes on with the picker closed. */
    background: options.background ?? false,
    description,
    setDescription: (next: string) => {
      setDescription(next)
      generation.clearError()
    },
    focus,
    focusField: () => setFocus((now) => now + 1),
    generate: () => {
      if (generation.run.kind === 'saving') {
        return
      }
      generation.generate(description)
    },
    /** As if just mounted: a run still going is released, and the description cleared. */
    reset: () => {
      generation.reset()
      setDescription('')
    }
  }
}

export type GenerateFace = ReturnType<typeof useGenerateFace>

function PromptTile({
  role,
  children
}: {
  role?: 'status'
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <span
      role={role}
      className={cn(
        TILE,
        'flex flex-col items-center justify-center gap-1.5 border-[1.5px] border-dashed border-foreground/40 bg-muted text-xs text-foreground'
      )}
    >
      {children}
    </span>
  )
}

const HINT_BUTTON = cn(
  TILE,
  'group/edit relative block overflow-hidden outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
)

/** The current face while a picture is being made: progress, and Cancel on hover or focus. */
export function GenerateFaceTile({ face }: { face: GenerateFace }): React.JSX.Element | null {
  const t = useTranslate()
  const { run } = face
  if (run.kind === 'running') {
    // Hover or focus swaps the spinner for an X and the word for Cancel, in the same spot.
    const AT_REST = 'group-hover/edit:hidden group-focus-visible/edit:hidden'
    const ON_HOVER = 'hidden group-hover/edit:inline group-focus-visible/edit:inline'
    return (
      <button
        type="button"
        aria-label={t('bots.avatar.generate.cancelRunning', 'Cancel generating')}
        onClick={face.cancel}
        className={HINT_BUTTON}
      >
        <PromptTile role="status">
          <span className="flex size-6 items-center justify-center">
            <LoadingSpinner className={cn('size-6', AT_REST)} />
            <X className={cn('size-6', ON_HOVER)} strokeWidth={1.75} />
          </span>
          <span className={AT_REST}>{t('bots.avatar.generate.generating', 'Generating…')}</span>
          <span className={ON_HOVER}>{t('bots.avatar.generate.cancel', 'Cancel')}</span>
          {face.background ? (
            // Closing the picker doesn't stop the run; the picture lands on its own.
            <span
              className={cn(
                '-mt-1 max-w-full px-2 text-center text-[11px] leading-4 text-balance text-muted-foreground',
                AT_REST
              )}
            >
              {t('bots.avatar.generate.closeAnytime', 'Close anytime')}
            </span>
          ) : null}
        </PromptTile>
      </button>
    )
  }
  return null
}

function DescriptionField({
  face,
  onClose,
  onSignIn
}: {
  face: GenerateFace
  onClose: () => void
  onSignIn: (agent: AvatarImageAgent) => void
}): React.JSX.Element {
  const t = useTranslate()
  const ref = useRef<HTMLTextAreaElement>(null)
  const count = face.focus
  const running = face.run.kind === 'running'
  // Esc cancels a run, or closes the field.
  const onEscape = running ? face.cancel : onClose
  const latestOnEscape = useRef(onEscape)
  useEffect(() => {
    latestOnEscape.current = onEscape
  })
  useEffect(() => {
    // Dialogs and popovers dismiss on a document capture listener, so this runs earlier, on
    // window, and marks the key handled.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.key === 'Escape' &&
        event.target === ref.current &&
        !isImeOwnedKeyboardEvent(event)
      ) {
        event.preventDefault()
        latestOnEscape.current()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])
  useEffect(() => {
    const box = ref.current
    if (count === 0 || !box || box.disabled) {
      return
    }
    // The field may still be folding open; it takes focus without scrolling the dialog.
    box.focus({ preventScroll: true })
    box.setSelectionRange(box.value.length, box.value.length)
  }, [count])
  const allSignedOut = face.agents.length > 0 && face.agent === null
  const ready =
    face.description.trim().length > 0 &&
    face.agent !== null &&
    !running &&
    face.run.kind !== 'saving'
  const onlySignedOutAgent = allSignedOut && face.agents.length === 1 ? face.agents[0].agent : null
  const placeholder = onlySignedOutAgent
    ? t('bots.avatar.generate.signInAgent', 'Sign in to {{agent}}', {
        agent: getAgentLabel(onlySignedOutAgent)
      })
    : allSignedOut
      ? t('bots.avatar.generate.signInToGenerate', 'Sign in to generate…')
      : t('bots.avatar.generate.placeholder', 'Describe a look…')
  return (
    <div
      className={cn(
        'flex items-end gap-1 rounded-md border border-input bg-background pr-1 dark:bg-input/30',
        allSignedOut
          ? 'bg-muted/40 dark:bg-input/15'
          : 'focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50'
      )}
    >
      <textarea
        ref={ref}
        value={face.description}
        disabled={allSignedOut}
        // Read-only, not disabled, so focus stays and Esc can cancel.
        readOnly={running}
        maxLength={MAX_AVATAR_DESCRIPTION_CHARS}
        placeholder={placeholder}
        aria-label={t('bots.avatar.generate.describe', 'Picture description')}
        onChange={(event) =>
          face.setDescription(event.currentTarget.value.replace(/\s*\n\s*/g, ' '))
        }
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            if (ready) {
              face.generate()
            }
          }
        }}
        // One line, scrolling sideways.
        wrap="off"
        className="block h-[30px] w-0 min-w-0 flex-1 resize-none overflow-hidden bg-transparent px-2.5 py-[5px] text-[13px] leading-[19px] text-foreground outline-none placeholder:text-muted-foreground read-only:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
      />
      <div className="flex shrink-0 items-center gap-1 py-[3px]">
        <AvatarGenerateAgentMenu
          agent={face.agent}
          agents={face.agents}
          disabled={running}
          onSelectAgent={(next) => {
            face.selectAgent(next)
            face.focusField()
          }}
          onSignIn={onSignIn}
        />
        <Button
          type="button"
          size="icon-xs"
          disabled={!ready}
          aria-label={t('bots.avatar.generate.button', 'Generate')}
          onClick={face.generate}
        >
          <ArrowUp />
        </Button>
      </div>
    </div>
  )
}

/** What takes the swatch row's place while Generate is open: the description field, with what
 *  it needs or an error under it. */
export function GenerateField({
  face,
  onClose,
  onOpenSignIn
}: {
  face: GenerateFace
  /** Esc, while no run goes on. */
  onClose: () => void
  /** Lets the host close its popover or dialog before navigating to Settings › Accounts. */
  onOpenSignIn?: (open: () => void) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { run } = face
  const signIn = (target: AvatarImageAgent): void => {
    const open = (): void => openAvatarAgentSignInSettings(target)
    if (onOpenSignIn) {
      onOpenSignIn(open)
    } else {
      open()
    }
  }
  const note: FieldNote | null =
    run.kind === 'error' && run.failure !== 'signed-out'
      ? { failure: run.failure, agent: run.agent ?? face.agent }
      : null
  // The last note stays while its row folds away, so the row shrinks instead of vanishing.
  const [lastNote, setLastNote] = useState<FieldNote | null>(note)
  if (note && !sameNote(note, lastNote)) {
    setLastNote(note)
  }
  const shownNote = note ?? lastNote
  // No agents known yet is not none found: the line waits for the first check's answer.
  const noAgent = useAvatarCapability() !== null && face.agents.length === 0
  return (
    // The carousel's 4px of slack under its tiles plus pt-2 makes the gap above 12px.
    <div className="pt-2">
      <DescriptionField face={face} onClose={onClose} onSignIn={signIn} />
      {noAgent ? (
        <p className="mt-1.5 text-xs text-muted-foreground">
          {t('bots.avatar.generate.needsAgent', 'Needs Codex or Grok signed in.')}
        </p>
      ) : null}
      <BotPictureRowFold open={note !== null}>
        {shownNote ? <FieldNoteLine note={shownNote} /> : null}
      </BotPictureRowFold>
    </div>
  )
}
