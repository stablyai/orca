import { Suspense, useCallback, useRef, useState, type Ref } from 'react'
import { CornerDownLeft } from 'lucide-react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import { getNativeChatSendShortcutKeys } from '@/lib/keyboard/native-chat-send-shortcut-label'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import { acceptAgentPickerArguments } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import {
  agentPickerButtonOrder,
  agentPickerComposerLaunchDraft,
  type AgentPickerDraft,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '#shared/agent-launch/picker/agent-launch-picker'
import { agentPickerLaunchDraftReady } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import type { LaunchPromptReadiness } from './launch-prompt-send-gate'
import {
  NATIVE_CHAT_SEND_BINDINGS,
  nativeChatEnterAction,
  nativeChatSendShortcut
} from '#shared/native-chat/input/composer/native-chat-send-shortcut'
import { AgentLaunchModelButton } from './AgentLaunchModelButton'
import { agentSurfaceName } from './AgentLaunchPickerTriggerLabel'
import { terminalPendingLabel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'

const loadPromptComposer = () => import('./AgentLaunchPromptComposer')
const AgentLaunchPromptComposer = lazy(() =>
  loadPromptComposer().then((m) => ({ default: m.AgentLaunchPromptComposer }))
)

/** Loads the prompt before its card opens; a failed load is the card's own to retry. */
export function preloadAgentLaunchPrompt(): void {
  loadPromptComposer().catch(() => {})
}

/** The filled button is the one the send key commits; the other takes the alternate chord. */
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
  const sendShortcut = useAppStoreKey('settings', nativeChatSendShortcut)
  return (
    <div className="ml-auto flex max-w-full flex-wrap justify-end gap-1">
      {agentPickerButtonOrder(entry).map((surface) => {
        const primary = surface === entry.defaultSurface
        const name =
          surface === 'chat'
            ? t('agentPicker.launchChat', 'Launch chat')
            : t('agentPicker.launchTerminal', 'Launch terminal')
        const blocked = surface === 'terminal' && terminalBlocked
        const sends = primary ? 'send' : 'alternate'
        const binding = NATIVE_CHAT_SEND_BINDINGS[sendShortcut][sends]
        return (
          <Button
            key={surface}
            type="button"
            size="sm"
            aria-label={name}
            aria-keyshortcuts={binding.replace('Mod', platform === 'darwin' ? 'Meta' : 'Control')}
            aria-description={blocked ? terminalPendingLabel(t) : undefined}
            disabled={disabled || blocked}
            variant={primary ? 'default' : 'ghost-muted'}
            onClick={() => onLaunch(surface)}
          >
            {primary ? name : agentSurfaceName(surface, t)}
            <span aria-hidden="true">
              <ShortcutKeyCombo
                keys={getNativeChatSendShortcutKeys(sendShortcut, sends)}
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
  const sendShortcut = useAppStoreKey('settings', nativeChatSendShortcut)
  const enterAction = (event: React.KeyboardEvent) =>
    nativeChatEnterAction(event, sendShortcut, getShortcutPlatform() === 'darwin')
  const composer = useRef<NativeChatComposerHandle>(null)
  const [uploading, setUploading] = useState(false)
  const locked = disabled || uploading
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
  // The send key launches the default way; a Launch button names its own before it submits the prompt.
  const surface = useRef<AgentPickerSurface | null>(null)
  const namedSurface = useRef(false)
  const blocked = (next: AgentPickerSurface) => next === 'terminal' && Boolean(terminalBlocked)
  const launch = (next: AgentPickerSurface): void => {
    if (locked || blocked(next)) {
      return
    }
    // The composer resolves pastes and pending files, then sends the captured launch its text.
    surface.current = next
    namedSurface.current = true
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
          (sendShortcut === 'enter'
            ? isScreenSubmitShortcut(event)
            : enterAction(event) === 'alternate' && !isImeOwnedKeyboardEvent(event))
        ) {
          event.preventDefault()
          event.stopPropagation()
          const alternate = entry.surfaces.find((next) => next !== entry.defaultSurface)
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
          if (enterAction(event) === 'send') {
            surface.current = null
            namedSurface.current = false
          }
        }}
      >
        <Suspense fallback={<div className="min-h-15" />}>
          <AgentLaunchPromptComposer
            entry={entry}
            composerRef={attachComposer}
            disabled={locked}
            pendingDefaultSurface={entry.defaultSurfacePending}
            onUploadingChange={setUploading}
            captureLaunch={() => {
              const current = getDraft()
              const launchDraft =
                current &&
                agentPickerComposerLaunchDraft(
                  entry,
                  acceptAgentPickerArguments(entry, current),
                  namedSurface.current ? (surface.current ?? undefined) : undefined,
                  namedSurface.current
                )
              surface.current = null
              namedSurface.current = false
              const readLaunchReadiness = (): LaunchPromptReadiness => {
                if (!launchDraft || blocked(launchDraft.surface)) {
                  return { ready: false, reason: 'refused' }
                }
                return agentPickerLaunchDraftReady(entry, launchDraft)
                  ? { ready: true }
                  : { ready: false, reason: 'default-surface-pending' }
              }
              return Object.assign(
                (prompt: string) =>
                  launchDraft && readLaunchReadiness().ready
                    ? onUse({ ...launchDraft, ...(prompt ? { prompt } : {}) })
                    : false,
                { readLaunchReadiness }
              )
            }}
          />
        </Suspense>
      </div>
      <div className="flex flex-wrap items-center gap-1 px-2 pb-2">
        <AgentLaunchModelButton
          {...{ entry, draft, getDraft, onDraftChange }}
          disabled={locked}
          onClosed={() => composer.current?.focus()}
        />
        <AgentLaunchSurfaceButtons
          {...{ entry, terminalBlocked }}
          disabled={locked}
          onLaunch={launch}
        />
      </div>
    </div>
  )
}
