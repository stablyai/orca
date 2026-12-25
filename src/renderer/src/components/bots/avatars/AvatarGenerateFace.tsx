// The run's progress on the carousel's current face, and the description field that takes the
// swatch row's place under it.
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, RotateCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { openAgentSettingsAction } from '@/components/settings/navigation/open-agent-settings'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ownBotHost } from '@/lib/bot-hosts'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import {
  MAX_AVATAR_DESCRIPTION_CHARS,
  type AvatarImageAgent
} from '../../../../../shared/avatar-generation/avatar-generation-contract'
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
import type { GenerateFaceOptions } from './use-avatar-generation'

const TILE = 'size-28 rounded-xl'

export type GenerateFaceDraft = { value: string; onChange: (value: string) => void }

/**
 * Generate's state, shared by the progress tile, the description field and the picture waiting.
 *
 * A host above the popover (New bot, Import, a bot's picture button) keeps the face, so a run goes on
 * with the popover closed: `background`. Its other options: see useAvatarGeneration.
 */
export function useGenerateFace(
  onReady: () => void,
  options: GenerateFaceOptions & { draft?: GenerateFaceDraft }
) {
  const generation = useAvatarGeneration(onReady, options)
  const [typed, setTyped] = useState<string | null>(null)
  // Mounted after a run started, the field shows what it was asked for until something is typed.
  const [asked, setAsked] = useState(generation.asked)
  if (generation.asked !== null && generation.asked !== asked) {
    setAsked(generation.asked)
  }
  const description = options.draft?.value ?? typed ?? asked ?? ''
  const setDescription = options.draft?.onChange ?? setTyped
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
    generate: () => generation.generate(description),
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
            // Closing the picker doesn't stop the run; the picture waits.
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
  promptRef,
  face,
  onSignIn
}: {
  promptRef: React.Ref<HTMLTextAreaElement>
  face: GenerateFace
  onSignIn: (agent: AvatarImageAgent) => void
}): React.JSX.Element {
  const t = useTranslate()
  const running = face.run.kind === 'running'
  const again = face.waiting !== null
  const generateLabel = again
    ? t('bots.avatar.generate.tryAgain', 'Try again')
    : t('bots.avatar.generate.button', 'Generate')
  const allSignedOut = face.agents.length > 0 && face.agent === null
  const status = face.agents.find((entry) => entry.agent === face.agent)?.status
  const ready = face.description.trim().length > 0 && status === 'ready' && !running
  const onlySignedOutAgent = allSignedOut && face.agents.length === 1 ? face.agents[0].agent : null
  const placeholder = onlySignedOutAgent
    ? t('bots.avatar.generate.signInAgent', 'Sign in to {{agent}}', {
        agent: getAgentLabel(onlySignedOutAgent)
      })
    : allSignedOut
      ? t('bots.avatar.generate.signInForPicture', 'Sign in to generate a picture')
      : t('bots.avatar.generate.placeholder', 'Describe a look…')
  const agentMenu = (
    <AvatarGenerateAgentMenu
      agent={face.agent}
      agents={face.agents}
      checking={status === 'checking'}
      disabled={running}
      onSelectAgent={(next) => {
        face.selectAgent(next)
        face.focusField()
      }}
      onSignIn={onSignIn}
    />
  )
  if (allSignedOut) {
    return (
      <div
        className={cn(
          'flex items-center gap-2',
          onlySignedOutAgent
            ? 'justify-between rounded-md border border-border px-2.5 py-2'
            : 'flex-col text-center'
        )}
      >
        <span className="text-xs text-muted-foreground">{placeholder}</span>
        {agentMenu}
      </div>
    )
  }
  return (
    <div className="rounded-md border border-input bg-background focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30">
      <ImeTextarea
        ref={promptRef}
        rows={1}
        value={face.description}
        // Read-only, not disabled, so focus stays and Esc can cancel.
        readOnly={running}
        maxLength={MAX_AVATAR_DESCRIPTION_CHARS}
        placeholder={placeholder}
        aria-label={t('bots.avatar.generate.describe', 'Picture description')}
        onChange={(event) =>
          face.setDescription(event.currentTarget.value.replace(/\s*\n\s*/g, ' '))
        }
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !isImeOwnedKeyboardEvent(event)) {
            event.preventDefault()
            if (ready) {
              face.generate()
            }
          }
        }}
        className="scrollbar-sleek my-1.5 block max-h-[4lh] min-h-[1lh] w-full min-w-0 field-sizing-content resize-none overflow-y-auto border-0 bg-transparent px-2.5 py-0 font-sans text-[13px] leading-5 wrap-anywhere text-foreground outline-none placeholder:text-muted-foreground read-only:text-muted-foreground"
      />
      <div className="flex min-w-0 items-center justify-between gap-1 px-1 pb-1">
        {agentMenu}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="icon-xs"
              // Use is the one filled button while a picture waits.
              variant={again ? 'ghost' : 'default'}
              disabled={!ready}
              aria-label={generateLabel}
              onClick={face.generate}
            >
              {again ? <RotateCw /> : <ArrowUp />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {generateLabel}
          </TooltipContent>
        </Tooltip>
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
  const root = useRef<HTMLDivElement>(null)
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
        event.target instanceof Node &&
        root.current?.contains(event.target) &&
        !isImeOwnedKeyboardEvent(event)
      ) {
        event.preventDefault()
        latestOnEscape.current()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])
  const promptHadFocus = useRef(false)
  const promptRef = useCallback((node: HTMLTextAreaElement | null) => {
    if (!node) {
      return
    }
    // A late capability check can replace the focused prompt with Settings or Sign in.
    return () => {
      promptHadFocus.current = document.activeElement === node
    }
  }, [])
  const lastFocusRequest = useRef(0)
  useLayoutEffect(() => {
    const requested = count !== lastFocusRequest.current
    lastFocusRequest.current = count
    const transfer =
      promptHadFocus.current &&
      (!document.activeElement || document.activeElement === document.body)
    promptHadFocus.current = false
    if (!requested && !transfer) {
      return
    }
    const box = root.current?.querySelector<HTMLTextAreaElement | HTMLButtonElement>(
      'textarea, button'
    )
    if (!box || box.disabled) {
      return
    }
    // The field may still be folding open; it takes focus without scrolling the dialog.
    box.focus({ preventScroll: true })
    if (box instanceof HTMLTextAreaElement) {
      box.setSelectionRange(box.value.length, box.value.length)
    }
  })
  const goToSettings = (open: () => void): void => {
    if (onOpenSignIn) {
      onOpenSignIn(open)
    } else {
      open()
    }
  }
  const signIn = (target: AvatarImageAgent): void =>
    goToSettings(() => openAvatarAgentSignInSettings(target))
  const settings =
    useAvatarCapability()?.length === 0 ? openAgentSettingsAction(ownBotHost().target, t) : null
  const note: FieldNote | null =
    run.kind === 'error' && (run.failure !== 'signed-out' || face.agent !== null)
      ? { failure: run.failure, agent: run.agent ?? face.agent }
      : null
  // The last note stays while its row folds away, so the row shrinks instead of vanishing.
  const [lastNote, setLastNote] = useState<FieldNote | null>(note)
  if (note && !sameNote(note, lastNote)) {
    setLastNote(note)
  }
  const shownNote = note ?? lastNote
  return (
    // The carousel's 4px of slack under its tiles plus pt-2 makes the gap above 12px.
    <div ref={root} className="pt-2">
      {settings ? (
        <div className="flex flex-col items-center gap-2">
          <p className="text-center text-xs text-balance text-muted-foreground">
            {t(
              'bots.avatar.generate.setupAgents',
              'Set up Codex, Grok or Antigravity to generate pictures.'
            )}
          </p>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => goToSettings(settings.onClick)}
          >
            {settings.label}
          </Button>
        </div>
      ) : (
        <DescriptionField promptRef={promptRef} face={face} onSignIn={signIn} />
      )}
      <BotPictureRowFold open={note !== null}>
        {shownNote ? <FieldNoteLine note={shownNote} /> : null}
      </BotPictureRowFold>
    </div>
  )
}
