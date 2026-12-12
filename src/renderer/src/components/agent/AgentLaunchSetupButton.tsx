import { useState, type ReactElement } from 'react'
import { AgentLaunchSetupSubmenu } from './AgentLaunchSetupSubmenu'
import { useTranslate } from '@/i18n/use-translate'
import { AgentLaunchSetupPanel } from './AgentLaunchSetupPanel'
import type {
  AgentPickerDraft,
  AgentPickerEntry,
  AgentPickerDraftOwner
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

import { useAgentPickerSetup, type AgentPickerSetupIdentity } from './agent-launch-picker-drafts'

export {
  invalidateAgentPickerDrafts,
  retireAgentPickerDrafts,
  useAgentPickerDraftScope
} from './agent-launch-picker-drafts'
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
  onUse: (draft: AgentPickerDraft) => boolean | void | Promise<boolean>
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
    // Why flex: the panel's min-h-0 shrinks the model list, so a capped card never clips the Launch row.
    <div className="flex min-h-0 flex-col overflow-y-auto scrollbar-sleek">
      {setup.ready ? (
        <AgentLaunchSetupPanel
          entry={entry}
          draft={setup.draft}
          getDraft={setup.getDraft}
          disabled={disabled}
          autoFocus={autoFocus}
          terminalBlocked={terminalBlocked}
          onDraftChange={setup.change}
          onUse={(draft) => {
            if (terminalBlocked && draft.surface === 'terminal') {
              return false
            }
            const options = { ...draft, surface: setup.draft.surface }
            delete options.prompt
            const accepted = setup.accept(options)
            if (!accepted) {
              return false
            }
            const launched = onUse(draft)
            if (launched === false) {
              return false
            }
            if (launched instanceof Promise) {
              void launched.then((result) => {
                if (result !== false) {
                  setup.consume(accepted)
                }
              })
            } else {
              setup.consume(accepted)
            }
            changeOpen(false)
            return launched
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
    >
      {panel}
    </AgentLaunchSetupSubmenu>
  )
}
