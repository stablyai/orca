import { Suspense, useCallback, useRef, type Ref } from 'react'
import { CornerDownLeft } from 'lucide-react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import type { NativeChatComposerHandle } from '../native-chat/composer/native-chat-composer-types'
import {
  acceptAgentPickerArguments,
  applyAgentPickerEdit
} from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import {
  agentPickerButtonOrder,
  type AgentPickerDraft,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { formatKeybinding } from '../../../../shared/keybindings/formatting'
import { AgentLaunchModelButton } from './AgentLaunchModelButton'
import { agentSurfaceName } from './AgentLaunchPickerTriggerLabel'
import { useAgentLaunchSetupState } from './agent-launch-setup-state'
import { useAgentLaunchProfile } from './launch-settings/use-agent-launch-profile'
import { terminalPendingLabel } from './launch-menu/new-tab-agent-menu-model'

const loadPromptComposer = () => import('./AgentLaunchPromptComposer')
const AgentLaunchPromptComposer = lazy(() =>
  loadPromptComposer().then((m) => ({ default: m.AgentLaunchPromptComposer }))
)

/** Loads the prompt before its card opens; a failed load is the card's own to retry. */
export function preloadAgentLaunchPrompt(): void {
  loadPromptComposer().catch(() => {})
}

/** The filled button is the one Enter commits; the other takes Mod+Enter. */
function AgentLaunchSurfaceButtons({
  entry,
  disabled,
  terminalBlocked,
  onLaunch
}: {
  entry: AgentPickerEntry
  disabled?: boolean
  terminalBlocked?: boolean
  onLaunch: (surface: AgentPickerSurface) => void
}): React.JSX.Element {
  const t = useTranslate()
  const platform = getShortcutPlatform()
  return (
    <div className="ml-auto flex max-w-full flex-wrap justify-end gap-1">
      {agentPickerButtonOrder(entry).map((surface) => {
        const primary = surface === entry.defaultSurface
        const name =
          surface === 'chat'
            ? t('agentPicker.launchChat', 'Launch chat')
            : t('agentPicker.launchTerminal', 'Launch terminal')
        const blocked = surface === 'terminal' && terminalBlocked
        return (
          <Button
            key={surface}
            type="button"
            size="sm"
            aria-label={name}
            aria-keyshortcuts={
              primary ? 'Enter' : platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter'
            }
            aria-description={blocked ? terminalPendingLabel(t) : undefined}
            disabled={disabled || blocked}
            variant={primary ? 'default' : 'ghost-muted'}
            onClick={() => onLaunch(surface)}
          >
            {primary ? name : agentSurfaceName(surface, t)}
            <span aria-hidden="true">
              <ShortcutKeyCombo
                keys={formatKeybinding(primary ? 'Enter' : 'Mod+Enter', platform)}
                renderKey={(key) => (key === 'Enter' ? <CornerDownLeft className="size-3" /> : key)}
                className="gap-0.5 opacity-60"
                keyCapClassName="min-w-0 border-0 bg-transparent p-0 text-2xs text-current shadow-none"
                separatorClassName="text-2xs text-current"
              />
            </span>
          </Button>
        )
      })}
    </div>
  )
}

/** An agent's launch card: the first prompt, what it runs on, and where it opens. */
export function AgentLaunchCard({
  entry,
  draft,
  getDraft,
  autoFocus,
  disabled,
  terminalBlocked,
  onDraftChange,
  onUse
}: {
  entry: AgentPickerEntry
  draft: AgentPickerDraft
  autoFocus: boolean
  getDraft: () => AgentPickerDraft | undefined
  disabled?: boolean
  terminalBlocked?: boolean
  onDraftChange: (draft: AgentPickerDraft) => void
  onUse: (draft: AgentPickerDraft) => boolean | void | Promise<boolean>
}): React.JSX.Element {
  const composer = useRef<NativeChatComposerHandle>(null)
  const focusPending = useRef(true)
  // A launch asked for while the lazy composer is still loading; it submits on mount.
  const pendingLaunch = useRef(false)
  const attachComposer: Ref<NativeChatComposerHandle> = useCallback(
    (handle: NativeChatComposerHandle | null): void => {
      composer.current = handle
      if (handle && autoFocus && focusPending.current) {
        focusPending.current = false
        // Why a frame later: the editor's element is not in the page yet, so focusing it now is lost.
        const active = document.activeElement
        requestAnimationFrame(() => {
          if (document.activeElement === active) {
            composer.current?.focus({ caretAtEnd: true })
          }
        })
      }
      if (handle?.submit && pendingLaunch.current) {
        pendingLaunch.current = false
        handle.submit()
      }
    },
    [autoFocus]
  )
  const state = useAgentLaunchSetupState(entry, draft, disabled, true)
  const profile = useAgentLaunchProfile({
    entry,
    state,
    disabled,
    browsing: false,
    switcher: false,
    installed: entry.surfaces.length > 0,
    searching: false,
    onEdit: (edit) => {
      const current = getDraft()
      if (current) {
        onDraftChange(applyAgentPickerEdit(entry, current, edit))
      }
    }
  })
  const launchEntry = profile.launchEntry
  // Enter launches the default way; a Launch button names its own before it submits the prompt.
  const surface = useRef(launchEntry.defaultSurface)
  const blocked = (next: AgentPickerSurface) => next === 'terminal' && Boolean(terminalBlocked)
  const launch = (next: AgentPickerSurface): void => {
    if (disabled || blocked(next)) {
      return
    }
    // The composer resolves pastes and pending files, then hands the text to onLaunch.
    surface.current = next
    if (composer.current?.submit) {
      composer.current.submit()
    } else {
      // Launching without the composer would skip its saved draft and paste resolution.
      pendingLaunch.current = true
    }
  }
  return (
    <div
      data-agent-launch-card=""
      className="flex w-full shrink-0 flex-col"
      onKeyDownCapture={(event) => {
        if (
          event.target instanceof Node &&
          event.currentTarget.contains(event.target) &&
          isScreenSubmitShortcut(event)
        ) {
          event.preventDefault()
          event.stopPropagation()
          const alternate = launchEntry.surfaces.find((next) => next !== launchEntry.defaultSurface)
          if (alternate && !event.repeat) {
            launch(alternate)
          }
        }
      }}
      // The menu around the card would take Tab, arrows and letters as its own.
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div
        onKeyDownCapture={(event) => {
          if (event.key === 'Enter') {
            surface.current = launchEntry.defaultSurface
          }
        }}
      >
        <Suspense fallback={<div className="min-h-15" />}>
          <AgentLaunchPromptComposer
            entry={entry}
            composerRef={attachComposer}
            disabled={disabled}
            onLaunch={(prompt) => {
              const current = getDraft()
              return current && !blocked(surface.current)
                ? onUse({
                    ...acceptAgentPickerArguments(entry, current),
                    surface: surface.current,
                    ...(prompt ? { prompt } : {})
                  })
                : false
            }}
          />
        </Suspense>
      </div>
      <div className="flex flex-wrap items-center gap-1 px-2 pb-2">
        <AgentLaunchModelButton
          {...{ entry, draft, getDraft, disabled, onDraftChange }}
          onClosed={() => composer.current?.focus()}
        />
        <AgentLaunchSurfaceButtons
          {...{ entry: launchEntry, disabled, terminalBlocked }}
          onLaunch={launch}
        />
      </div>
    </div>
  )
}
