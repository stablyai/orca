import { useState, type ReactElement } from 'react'
import { AgentLaunchSetupSubmenu } from './AgentLaunchSetupSubmenu'
import { useTranslate } from '@/i18n/use-translate'
import { AgentLaunchCard, preloadAgentLaunchPrompt } from './AgentLaunchCard'
import type {
  AgentPickerDraft,
  AgentPickerEntry,
  AgentPickerDraftOwner
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

import { useAgentPickerSetup, type AgentPickerSetupIdentity } from './agent-launch-picker-drafts'
import type { AgentLaunchAnswer } from './AgentLaunchPromptComposer'
import { closeAgentPickerWhenLaunched } from './launch-menu/close-agent-picker-when-launched'

export { retireAgentPickerDrafts, useAgentPickerDraftScope } from './agent-launch-picker-drafts'
export type { AgentPickerSetupIdentity } from './agent-launch-picker-drafts'

export function AgentLaunchSetupButton({
  entry,
  draftScope,
  draftId = 'agent',
  preset,
  initial,
  seed,
  renderAnchor,
  disabled,
  terminalBlocked,
  open: controlledOpen,
  onOpenChange,
  returnFocus,
  onUse
}: {
  entry: AgentPickerEntry
  draftScope?: AgentPickerDraftOwner
  draftId?: string
  preset?: AgentPickerSetupIdentity
  initial?: AgentPickerDraft
  seed?: AgentPickerDraft
  renderAnchor: (trigger: ReactElement) => ReactElement
  disabled?: boolean
  terminalBlocked?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  returnFocus?: () => void
  onUse: (draft: AgentPickerDraft) => AgentLaunchAnswer
}) {
  const t = useTranslate()
  const [localOpen, setOpen] = useState(false)
  const open = controlledOpen ?? localOpen
  const setup = useAgentPickerSetup({
    entry,
    initial,
    seed,
    draftScope,
    draftId,
    preset,
    open
  })
  const changeOpen = (next: boolean) => {
    if (next) {
      setup.activate()
    }
    if (controlledOpen === undefined) {
      setOpen(next)
    }
    onOpenChange?.(next)
  }
  const panel = (autoFocus: boolean) => (
    <div className="flex min-h-0 flex-col overflow-y-auto scrollbar-sleek">
      {setup.ready ? (
        <AgentLaunchCard
          autoFocus={autoFocus}
          entry={entry}
          draft={setup.draft}
          getDraft={setup.getDraft}
          disabled={disabled}
          terminalBlocked={terminalBlocked}
          onDraftChange={setup.change}
          onUse={(draft) => {
            if (terminalBlocked && draft.surface === 'terminal') {
              return false
            }
            const options = { ...draft, surface: setup.draft.surface }
            delete options.prompt
            if (!setup.accept(options)) {
              return false
            }
            const accepted = onUse(draft)
            return closeAgentPickerWhenLaunched(
              () => changeOpen(false),
              accepted,
              draft,
              entry.catalog
            )
          }}
        />
      ) : null}
    </div>
  )
  return (
    <AgentLaunchSetupSubmenu
      open={open}
      onOpenChange={changeOpen}
      renderAnchor={renderAnchor}
      disabled={disabled}
      label={t('agentPicker.configure', 'Configure {{agent}}', { agent: entry.label })}
      returnFocus={returnFocus}
      onHoverIntent={preloadAgentLaunchPrompt}
    >
      {panel}
    </AgentLaunchSetupSubmenu>
  )
}
