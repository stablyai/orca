import { terminalPendingLabel } from './launch-menu/new-tab-agent-menu-model'
import { Suspense, useCallback, useImperativeHandle, useRef, type ReactNode, type Ref } from 'react'
import { CornerDownLeft, MessageSquare, SquareTerminal } from 'lucide-react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type { NativeChatComposerHandle } from '../native-chat/composer/native-chat-composer-types'
import { NativeChatSessionOptionRows } from '../native-chat/session/options/controls/NativeChatSessionOptionRows'
import type { SessionOptionDescriptor } from '../../../../shared/native-chat/input/native-chat-session-options'
import type { AgentPickerEdit } from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import { AgentLaunchSetupPermission } from './AgentLaunchSetupPermission'
import { chatUnavailableLabel, entrySetupLabel } from './launch-menu/agent-menu-row-presentation'
import {
  agentPickerButtonOrder,
  type AgentPickerDraft,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { formatKeybinding } from '../../../../shared/keybindings/formatting'

const AgentLaunchPromptComposer = lazy(() =>
  import('./AgentLaunchPromptComposer').then((m) => ({ default: m.AgentLaunchPromptComposer }))
)

export type AgentLaunchSetupFooterHandle = { launch: (surface: AgentPickerSurface) => void }

/** Chat and Terminal split the row. The filled button is the one Enter commits. */
export function AgentLaunchSurfaceButtons({
  entry,
  surfaces = agentPickerButtonOrder(entry),
  verb,
  disabled,
  unavailable,
  primary,
  onSelect
}: {
  entry: AgentPickerEntry
  surfaces?: readonly AgentPickerSurface[]
  verb: 'launch' | 'open'
  disabled?: boolean
  /** Why a surface can't be chosen now; its button is disabled. */
  unavailable?: Partial<Record<AgentPickerSurface, string>>
  primary: AgentPickerSurface
  onSelect: (surface: AgentPickerSurface) => void
}): React.JSX.Element {
  const t = useTranslate()
  const platform = getShortcutPlatform()
  const surfaceIcon = (surface: AgentPickerSurface) =>
    surface === 'chat' ? <MessageSquare /> : <SquareTerminal />
  const surfaceLabel = (surface: AgentPickerSurface) =>
    verb === 'open'
      ? surface === 'chat'
        ? t('agentPicker.openAsChat', 'Open as chat')
        : t('agentPicker.openAsTerminal', 'Open as terminal')
      : surface === 'chat'
        ? t('agentPicker.launchChat', 'Launch chat')
        : t('agentPicker.launchTerminal', 'Launch terminal')
  return (
    <div className="grid w-full max-w-full auto-cols-fr grid-flow-col gap-2">
      {surfaces.map((next) => {
        const isPrimary = next === primary
        const label = surfaceLabel(next)
        const reason = unavailable?.[next]
        return (
          <Button
            key={next}
            type="button"
            size="sm"
            className="min-w-0 w-full"
            aria-label={label}
            aria-keyshortcuts={
              isPrimary ? 'Enter' : platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter'
            }
            disabled={disabled || reason !== undefined}
            aria-description={reason}
            variant={isPrimary ? 'default' : 'outline'}
            onClick={() => onSelect(next)}
          >
            {surfaceIcon(next)}
            <span className="mr-auto truncate">{label}</span>
            <span aria-hidden="true">
              <ShortcutKeyCombo
                keys={formatKeybinding(isPrimary ? 'Enter' : 'Mod+Enter', platform)}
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

/** Open as chat or terminal: each takes the pane's setup and closes, like the launch buttons. */
export function AgentLaunchOpenAs({
  entry,
  disabled,
  onChoose
}: {
  entry: AgentPickerEntry
  disabled?: boolean
  onChoose: (surface: AgentPickerSurface) => void
}) {
  const t = useTranslate()
  const order = agentPickerButtonOrder(entry)
  if (!order.length) {
    return null
  }
  const unavailable = entry.rows.find((row) => row.kind === 'chat-unavailable')
  // Why this place refuses a chat the agent has; a disabled button can't show it on hover.
  const chatRefused =
    !entry.surfaces.includes('chat') && unavailable?.kind === 'chat-unavailable'
      ? chatUnavailableLabel(unavailable.reason, t)
      : undefined
  const reasons: Partial<Record<AgentPickerSurface, string>> = {
    chat: entry.surfaces.includes('chat')
      ? undefined
      : (chatRefused ?? t('agentPicker.noChat', 'No chat for {{agent}}', { agent: entry.label })),
    terminal: entry.surfaces.includes('terminal')
      ? undefined
      : t('agentPicker.noTerminal', 'No terminal for {{agent}}', { agent: entry.label })
  }
  // A surface the agent lacks stays as a disabled button that says why.
  const missing = (['chat', 'terminal'] as const).filter((surface) => !order.includes(surface))
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center">
        <AgentLaunchSurfaceButtons
          entry={entry}
          surfaces={[...missing, ...order]}
          verb="open"
          disabled={disabled}
          unavailable={reasons}
          primary={entry.defaultSurface}
          onSelect={onChoose}
        />
        {entrySetupLabel(entry, t) ? (
          <span className="ml-auto text-xs text-muted-foreground">{entrySetupLabel(entry, t)}</span>
        ) : null}
      </div>
      {chatRefused ? <p className="text-xs text-muted-foreground">{chatRefused}</p> : null}
    </div>
  )
}

/** The optional first prompt and the Launch buttons, which send whatever it holds. */
export function AgentLaunchSetupFooter({
  entry,
  ref,
  disabled,
  terminalBlocked,
  onLaunch
}: {
  entry: AgentPickerEntry
  ref?: Ref<AgentLaunchSetupFooterHandle>
  disabled?: boolean
  terminalBlocked?: boolean
  onLaunch: (surface: AgentPickerSurface, prompt?: string) => boolean | void | Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const composer = useRef<NativeChatComposerHandle>(null)
  // A launch asked for while the lazy composer is still loading; it submits on mount.
  const pendingLaunch = useRef(false)
  const attachComposer = useCallback((handle: NativeChatComposerHandle | null): void => {
    composer.current = handle
    if (handle?.submit && pendingLaunch.current) {
      pendingLaunch.current = false
      handle.submit()
    }
  }, [])
  // Enter launches the default way; a Launch button names its own before it submits the prompt.
  const surface = useRef(entry.defaultSurface)
  const launch = (next: AgentPickerSurface): void => {
    if (disabled || (next === 'terminal' && terminalBlocked)) {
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
  useImperativeHandle(ref, () => ({ launch }))
  return (
    <>
      <div
        className="border-t border-border px-3 pt-3 pb-2"
        onKeyDownCapture={(event) => {
          if (event.key === 'Enter') {
            surface.current = entry.defaultSurface
          }
        }}
      >
        <Suspense fallback={<div className="min-h-[54px]" />}>
          <AgentLaunchPromptComposer
            entry={entry}
            composerRef={attachComposer}
            disabled={disabled}
            onLaunch={(prompt) =>
              surface.current === 'terminal' && terminalBlocked
                ? false
                : onLaunch(surface.current, prompt)
            }
          />
        </Suspense>
      </div>
      {/* Why 12px: matches the search row's inset, so the card's edges read balanced. */}
      <div className="flex items-center px-3 pb-3">
        <AgentLaunchSurfaceButtons
          entry={entry}
          disabled={disabled}
          verb="launch"
          primary={entry.defaultSurface}
          unavailable={terminalBlocked ? { terminal: terminalPendingLabel(t) } : undefined}
          onSelect={launch}
        />
      </div>
    </>
  )
}

/** Unified select-mode footer tray (effort, permission, open-as) with no horizontal borders. */
export function AgentLaunchSetupSelectFooter({
  entry,
  draft,
  optionRows,
  currentModel,
  installed,
  searching,
  disabled,
  density = 'model',
  onEdit,
  children
}: {
  entry: AgentPickerEntry
  draft: AgentPickerDraft
  optionRows: readonly SessionOptionDescriptor[]
  currentModel: string | undefined
  installed: boolean
  searching: boolean
  disabled?: boolean
  density?: 'model' | 'switcher'
  onEdit: (edit: AgentPickerEdit) => void
  children?: ReactNode
}): React.JSX.Element | null {
  if (density === 'switcher') {
    return (
      <div className="flex h-[38px] shrink-0 flex-col justify-center border-t border-border px-2.5">
        <AgentLaunchSetupOptionBar
          {...{ entry, currentModel, onEdit }}
          optionRows={installed ? optionRows : []}
          alwaysShow
        />
      </div>
    )
  }
  const showOptions = installed && !searching
  const hasFooter =
    (showOptions && (optionRows.length > 0 || Boolean(entry.keptSetup?.permissions))) ||
    (Boolean(children) && (installed || searching))
  if (!hasFooter) {
    return null
  }
  return (
    <div className="flex shrink-0 flex-col gap-2 bg-muted/45 px-2.5 py-2">
      {showOptions ? (
        <>
          <AgentLaunchSetupOptionBar
            entry={entry}
            optionRows={optionRows}
            currentModel={currentModel}
            onEdit={onEdit}
          />
          <AgentLaunchSetupPermission {...{ entry, draft, disabled }} onEdit={onEdit} />
        </>
      ) : null}
      {installed || searching ? children : null}
    </div>
  )
}

/** Inline effort and speed toggles for the active agent inside the setup panel. */
export function AgentLaunchSetupOptionBar({
  entry,
  optionRows,
  currentModel,
  alwaysShow,
  onEdit
}: {
  entry: AgentPickerEntry
  optionRows: readonly SessionOptionDescriptor[]
  currentModel: string | undefined
  alwaysShow?: boolean
  onEdit: (edit: AgentPickerEdit) => void
}): React.JSX.Element | null {
  if (!optionRows.length && !alwaysShow) {
    return null
  }
  return (
    <div className="flex min-w-0 items-center">
      <div className="min-w-0 flex-1">
        <NativeChatSessionOptionRows
          options={optionRows}
          shownReason={null}
          pendingIds={new Set()}
          divided={false}
          layout="inline"
          onSet={(option, value) => {
            if (entry.textGeneration && value === 'arguments') {
              return
            }
            onEdit(
              option.id === 'fastMode' || option.id === 'serviceTier'
                ? { kind: 'speed', key: option.id, value: String(value), model: currentModel }
                : { kind: 'choice', patch: { options: { [option.id]: String(value) } } }
            )
          }}
          onAction={() => {}}
        />
      </div>
    </div>
  )
}
