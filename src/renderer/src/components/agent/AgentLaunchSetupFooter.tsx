import { createPortal } from 'react-dom'
import type { ReactNode } from 'react'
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
  if (option.id === 'cyberAccessProgram') {
    return {
      kind: 'choice',
      patch: {
        ...(value === 'daybreakBlue' && currentModel ? { model: currentModel } : {}),
        options: { cyberAccessProgram: value === 'daybreakBlue' ? 'daybreakBlue' : null }
      }
    }
  }
  return option.id === 'fastMode' || option.id === 'serviceTier'
    ? { kind: 'speed', key: option.id, value: String(value), model: currentModel }
    : { kind: 'choice', patch: { options: { [option.id]: String(value) } } }
}

/** The picker's footer tray (effort, permission, open-as) with no horizontal borders. */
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
  effortAction,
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
  effortAction?: ReactNode
  onEdit: (edit: AgentPickerEdit) => void
  children?: ReactNode
}): React.JSX.Element | null {
  if (density === 'switcher') {
    return (
      <>
        <div className="flex h-[38px] shrink-0 flex-col justify-center border-t border-border px-2.5">
          <AgentLaunchSetupOptionBar
            {...{ entry, currentModel, optionWriteInFlight, onEdit }}
            optionRows={installed ? optionRows : []}
            effortAction={installed ? effortAction : null}
            alwaysShow
          />
        </div>
        {installed && entry.keptSetup?.permissions ? (
          <div className="shrink-0 border-t border-border px-2.5 py-2">
            <AgentLaunchSetupPermission {...{ entry, draft, disabled, onEdit }} />
          </div>
        ) : null}
      </>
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
function AgentLaunchSetupOptionBar({
  entry,
  optionRows,
  currentModel,
  alwaysShow,
  effortAction,
  optionWriteInFlight,
  onEdit
}: {
  entry: AgentPickerEntry
  optionRows: readonly SessionOptionDescriptor[]
  currentModel: string | undefined
  alwaysShow?: boolean
  effortAction?: ReactNode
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
          effortAction={effortAction}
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
