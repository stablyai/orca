import type { ReactNode, RefObject } from 'react'
import {
  AgentLaunchSetupFooter,
  AgentLaunchSetupOptionBar,
  AgentLaunchSetupSelectFooter,
  type AgentLaunchSetupFooterHandle
} from '../AgentLaunchSetupFooter'
import type { SessionOptionDescriptor } from '../../../../../shared/native-chat/input/native-chat-session-options'
import { AgentPickerChoiceRows, type AgentPickerChoice } from '../agent-picker-search-rows'
import { acceptAgentPickerArguments } from '../../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import type { AgentPickerEdit } from '../../../../../shared/agent-launch/picker/agent-launch-picker-edits'
import type {
  AgentPickerDraft,
  AgentPickerEntry,
  AgentPickerSurface
} from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentLaunchProfileControl } from './use-agent-launch-profile'

export function AgentLaunchSetupPanelFooter({
  mode,
  entry,
  draft,
  optionRows,
  currentModel,
  installed,
  searching,
  disabled,
  isSwitcher,
  density,
  choices,
  choiceList,
  footer,
  profile,
  optionWriteInFlight,
  effortSlot,
  terminalBlocked,
  onEdit,
  onUse,
  getDraft,
  onFocusSearchInput,
  children
}: {
  mode: 'launch' | 'select'
  entry: AgentPickerEntry
  draft: AgentPickerDraft
  optionRows: readonly SessionOptionDescriptor[]
  currentModel: string | undefined
  installed: boolean
  searching: boolean
  disabled?: boolean
  isSwitcher: boolean
  density: 'model' | 'switcher'
  choices: readonly AgentPickerChoice[]
  choiceList: RefObject<HTMLDivElement | null>
  footer: RefObject<AgentLaunchSetupFooterHandle | null>
  profile: AgentLaunchProfileControl
  optionWriteInFlight?: boolean
  effortSlot?: HTMLElement | null
  terminalBlocked?: boolean
  onEdit: (edit: AgentPickerEdit) => void
  onUse: (draft: AgentPickerDraft) => boolean | void | Promise<boolean>
  getDraft: () => AgentPickerDraft | undefined
  onFocusSearchInput: () => void
  children?: ReactNode
}): React.JSX.Element {
  return mode === 'select' ? (
    <>
      <AgentLaunchSetupSelectFooter
        {...{ entry, draft, optionRows, currentModel, installed, searching, disabled }}
        {...{ density, onEdit, optionWriteInFlight }}
        profileRow={profile.profileRow}
        effortSlot={isSwitcher ? null : effortSlot}
      >
        {children}
      </AgentLaunchSetupSelectFooter>
      {choices.length && !searching ? (
        <AgentPickerChoiceRows
          ref={choiceList}
          {...{ choices, disabled }}
          onLeaveUp={onFocusSearchInput}
        />
      ) : null}
    </>
  ) : (
    <>
      {installed && !searching && optionRows.length > 0 ? (
        <div className="shrink-0 px-2.5 py-1.5">
          <AgentLaunchSetupOptionBar {...{ entry, optionRows, currentModel }} onEdit={onEdit} />
        </div>
      ) : null}
      <AgentLaunchSetupFooter
        ref={footer}
        entry={profile.launchEntry}
        profileRow={profile.profileRow}
        terminalBlocked={terminalBlocked}
        disabled={disabled}
        onLaunch={(surface: AgentPickerSurface, prompt) => {
          const current = getDraft()
          return current
            ? onUse({
                ...acceptAgentPickerArguments(entry, current),
                surface,
                ...(prompt ? { prompt } : {})
              })
            : false
        }}
      />
    </>
  )
}
