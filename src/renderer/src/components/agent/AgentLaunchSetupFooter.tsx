import { createPortal } from 'react-dom'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatSessionOptionRows } from '../native-chat/session/options/controls/NativeChatSessionOptionRows'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../shared/native-chat/input/native-chat-session-options'
import type { AgentPickerEdit } from '../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import { AgentLaunchSetupPermission } from './AgentLaunchSetupPermission'
import { AgentLaunchEffortColumn } from './AgentLaunchEffortColumn'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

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

/** The picker's footer tray (Done, permission, open-as) with no horizontal borders. */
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
  onDone,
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
  /** Combined model+effort picker: confirm the current pick and close. */
  onDone?: () => void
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
  const showDone = Boolean(onDone) && optionsDocked && installed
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
    showDone ||
    (showOptions &&
      ((!optionsDocked && optionRows.length > 0) ||
        Boolean(entry.keptSetup?.permissions) ||
        Boolean(children)))
  if (!hasFooter) {
    return column
  }
  const permissionRow =
    showOptions && entry.keptSetup?.permissions ? (
      <AgentLaunchSetupPermission {...{ entry, draft, disabled }} onEdit={onEdit} />
    ) : null
  return (
    <div
      className={
        optionsDocked
          ? 'flex shrink-0 flex-col gap-2 border-t border-border px-2 py-2'
          : 'flex shrink-0 flex-col gap-2 bg-muted/45 px-2.5 py-2'
      }
    >
      {showOptions && !optionsDocked ? (
        <AgentLaunchSetupOptionBar
          entry={entry}
          optionRows={optionRows}
          currentModel={currentModel}
          onEdit={onEdit}
        />
      ) : null}
      {permissionRow || showDone || (showOptions && Boolean(children)) ? (
        <div className="flex min-w-0 items-center gap-2">
          {permissionRow ?? (showOptions ? children : null)}
          {showDone && onDone ? (
            <AgentLaunchSetupDoneButton disabled={disabled} onDone={onDone} />
          ) : null}
        </div>
      ) : null}
      {permissionRow && showOptions ? children : null}
      {column}
    </div>
  )
}

function AgentLaunchSetupDoneButton({
  disabled,
  onDone
}: {
  disabled?: boolean
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      type="button"
      variant="default"
      size="xs"
      className="ml-auto"
      disabled={disabled}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onDone()
      }}
    >
      {t('agentPicker.done', 'Done')}
    </Button>
  )
}

const NO_HELD_OPTIONS: ReadonlySet<string> = new Set()

/** Inline effort and speed toggles for the active agent inside the setup panel. */
function AgentLaunchSetupOptionBar({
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
