import { terminalPendingLabel } from './launch-menu/new-tab-agent-menu-model'
import { createPortal } from 'react-dom'
import {
  Suspense,
  useImperativeHandle,
  useRef,
  useSyncExternalStore,
  type ReactNode,
  type Ref
} from 'react'
import { CornerDownLeft, MessageSquare, SquareTerminal } from 'lucide-react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type { NativeChatComposerHandle } from '../native-chat/composer/native-chat-composer-types'
import { NativeChatSessionOptionRows } from '../native-chat/session/options/controls/NativeChatSessionOptionRows'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../shared/native-chat/input/native-chat-session-options'
import type { AgentPickerEdit } from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import { AgentLaunchSetupPermission } from './AgentLaunchSetupPermission'
import { AgentLaunchCodexProfileRow, useCodexProfiles } from './AgentLaunchCodexProfileRow'
import { AgentLaunchEffortColumn } from './AgentLaunchEffortColumn'
import {
  agentPickerButtonOrder,
  type AgentPickerDraft,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { formatKeybinding } from '../../../../shared/keybindings/formatting'
import { codexProfileChatOffered } from '@/lib/agent-session/launch/codex-profile-chat-support'
import { subscribeRuntimeCompatibilityStatus } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'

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

/** The optional first prompt and the Launch buttons, which send whatever it holds. */
export function AgentLaunchSetupFooter({
  entry: pickedEntry,
  draft,
  onEdit,
  ref,
  disabled,
  terminalBlocked,
  onLaunch
}: {
  entry: AgentPickerEntry
  draft: AgentPickerDraft
  onEdit: (edit: AgentPickerEdit) => void
  ref?: Ref<AgentLaunchSetupFooterHandle>
  disabled?: boolean
  terminalBlocked?: boolean
  onLaunch: (surface: AgentPickerSurface, prompt?: string) => boolean | void | Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const catalog = useCodexProfiles(pickedEntry)
  const needsReselection = Boolean(
    draft.codexProfile &&
    (catalog.accountId === undefined ||
      draft.codexProfileAccountId !== catalog.accountId ||
      !catalog.profileHomeBinding ||
      draft.codexProfileHomeBinding !== catalog.profileHomeBinding)
  )
  const launchDisabled = disabled || needsReselection
  // A paired host's answer arrives after the first render, when the profile row probes it.
  const chatTakesProfile = useSyncExternalStore(subscribeRuntimeCompatibilityStatus, () =>
    codexProfileChatOffered(pickedEntry.draftTarget?.executionHostId)
  )
  // A host without profile chats starts a Codex profile only as a terminal, so this launch offers only that.
  const entry: AgentPickerEntry =
    draft.codexProfile && pickedEntry.surfaces.includes('terminal') && !chatTakesProfile
      ? { ...pickedEntry, surfaces: ['terminal'], defaultSurface: 'terminal' }
      : pickedEntry
  const composer = useRef<NativeChatComposerHandle>(null)
  // A launch asked for while the lazy composer is still loading; it submits on mount.
  const pendingLaunch = useRef(false)
  const attachComposer = useLatestHandler((handle: NativeChatComposerHandle | null): void => {
    composer.current = handle
    if (handle?.submit && pendingLaunch.current) {
      pendingLaunch.current = false
      if (!launchDisabled) {
        handle.submit()
      }
    }
  })
  // Enter launches the default way; a Launch button names its own before it submits the prompt.
  const surface = useRef(entry.defaultSurface)
  const launch = (requested: AgentPickerSurface): void => {
    const next = entry.surfaces.includes(requested) ? requested : entry.defaultSurface
    if (launchDisabled || (next === 'terminal' && terminalBlocked)) {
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
  const submit = useLatestHandler((prompt: string) => {
    // The composer may finish pending paste or file work after an account switch.
    const next = entry.surfaces.includes(surface.current) ? surface.current : entry.defaultSurface
    return launchDisabled || (next === 'terminal' && terminalBlocked)
      ? false
      : onLaunch(next, prompt)
  })
  useImperativeHandle(ref, () => ({ launch }))
  return (
    <>
      <div className="shrink-0 px-2.5 py-1.5 empty:hidden">
        <AgentLaunchCodexProfileRow {...{ catalog, draft, needsReselection, onEdit }} />
      </div>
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
            disabled={launchDisabled}
            onLaunch={submit}
          />
        </Suspense>
      </div>
      {/* Why 12px: matches the search row's inset, so the card's edges read balanced. */}
      <div className="flex items-center px-3 pb-3">
        <AgentLaunchSurfaceButtons
          entry={entry}
          disabled={launchDisabled}
          verb="launch"
          primary={entry.defaultSurface}
          unavailable={terminalBlocked ? { terminal: terminalPendingLabel(t) } : undefined}
          onSelect={launch}
        />
      </div>
    </>
  )
}

/** The draft edit a session option's new value makes; none for a text action's Arguments. */
export function optionEdit(
  entry: AgentPickerEntry,
  option: SessionOptionDescriptor,
  value: SessionOptionValue,
  currentModel: string | undefined
): AgentPickerEdit | null {
  if (entry.textGeneration && value === 'arguments') {
    return null
  }
  return option.id === 'fastMode' || option.id === 'serviceTier'
    ? { kind: 'speed', key: option.id, value: String(value), model: currentModel }
    : { kind: 'choice', patch: { options: { [option.id]: String(value) } } }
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
  optionWriteInFlight,
  density = 'model',
  effortSlot,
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
  optionWriteInFlight?: boolean
  density?: 'model' | 'switcher'
  /** The column beside the models; effort and speed go there, so the tray holds only the rest. */
  effortSlot?: HTMLElement | null
  onEdit: (edit: AgentPickerEdit) => void
  children?: ReactNode
}): React.JSX.Element | null {
  if (density === 'switcher') {
    return (
      <div className="flex h-[38px] shrink-0 flex-col justify-center border-t border-border px-2.5">
        <AgentLaunchSetupOptionBar
          {...{ entry, currentModel, optionWriteInFlight, onEdit }}
          optionRows={installed ? optionRows : []}
          alwaysShow
        />
      </div>
    )
  }
  const showOptions = installed && !searching
  const optionsDocked = Boolean(effortSlot)
  const column =
    effortSlot && installed
      ? createPortal(
          <AgentLaunchEffortColumn
            options={optionRows}
            onSet={(option, value) => {
              const edit = optionEdit(entry, option, value, currentModel)
              if (edit) {
                onEdit(edit)
              }
            }}
          />,
          effortSlot
        )
      : null
  const hasFooter =
    showOptions &&
    ((!optionsDocked && optionRows.length > 0) ||
      Boolean(entry.keptSetup?.permissions) ||
      Boolean(children))
  if (!hasFooter) {
    return column
  }
  return (
    <div
      className={
        optionsDocked
          ? 'flex shrink-0 flex-col gap-2 border-t border-border px-2 py-2'
          : 'flex shrink-0 flex-col gap-2 bg-muted/45 px-2.5 py-2'
      }
    >
      {showOptions ? (
        <>
          {optionsDocked ? null : (
            <AgentLaunchSetupOptionBar
              entry={entry}
              optionRows={optionRows}
              currentModel={currentModel}
              onEdit={onEdit}
            />
          )}
          <AgentLaunchSetupPermission {...{ entry, draft, disabled }} onEdit={onEdit} />
        </>
      ) : null}
      {showOptions ? children : null}
      {column}
    </div>
  )
}

const NO_HELD_OPTIONS: ReadonlySet<string> = new Set()

/** Inline effort and speed toggles for the active agent inside the setup panel. */
export function AgentLaunchSetupOptionBar({
  entry,
  optionRows,
  currentModel,
  alwaysShow,
  optionWriteInFlight,
  onEdit
}: {
  entry: AgentPickerEntry
  optionRows: readonly SessionOptionDescriptor[]
  currentModel: string | undefined
  alwaysShow?: boolean
  optionWriteInFlight?: boolean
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
          pendingIds={
            optionWriteInFlight ? new Set(optionRows.map((row) => row.id)) : NO_HELD_OPTIONS
          }
          divided={false}
          layout="inline"
          onSet={(option, value) => {
            if (optionWriteInFlight) {
              return
            }
            const edit = optionEdit(entry, option, value, currentModel)
            if (edit) {
              onEdit(edit)
            }
          }}
          onAction={() => {}}
        />
      </div>
    </div>
  )
}
