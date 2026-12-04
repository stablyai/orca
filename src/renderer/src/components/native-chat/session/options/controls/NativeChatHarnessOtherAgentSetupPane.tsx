import { useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { AgentLaunchSetupPanel } from '../../../../agent/AgentLaunchSetupPanel'
import { useAgentPickerSetup } from '../../../../agent/agent-launch-picker-drafts'
import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import type {
  AgentPickerDraft,
  AgentPickerDraftOwner,
  AgentPickerEntry
} from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentPickerEffectiveChoices } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-effective-choices'
import type { AgentSessionPendingProviderSwitchSummary } from '../../../../../../../shared/agent-session/agent-session-wire'
import {
  pendingDraftForEntry,
  switchOptionsFromChoices,
  switchModelLabel
} from './native-chat-harness-switcher-options'

/** Setup for an agent the chat doesn't run: a commit picks it for the composer's next sends. */
export function NativeChatHarnessOtherAgentSetupPane({
  entry,
  draftScope,
  pendingSwitch,
  disabled,
  onCommit,
  onClose
}: {
  entry: AgentPickerEntry
  draftScope: AgentPickerDraftOwner
  pendingSwitch: AgentSessionPendingProviderSwitchSummary | undefined
  disabled: boolean
  onCommit: (
    agent: TuiAgent,
    options: Record<string, string> | undefined,
    modelLabel?: string
  ) => Promise<boolean>
  onClose: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const seed = useMemo(() => pendingDraftForEntry(entry, pendingSwitch), [entry, pendingSwitch])
  const setup = useAgentPickerSetup({
    entry,
    initial: seed,
    seed,
    surface: 'chat',
    draftScope,
    mode: 'select',
    open: true
  })
  if (!setup.ready) {
    return null
  }
  const commitDraft = (draft: AgentPickerDraft, close: boolean): void => {
    const chatDraft: AgentPickerDraft = { ...draft, surface: 'chat' }
    if (!setup.accept(chatDraft, !close)) {
      return
    }
    const effective = agentPickerEffectiveChoices(entry, chatDraft)
    void onCommit(
      entry.agent,
      switchOptionsFromChoices(effective),
      switchModelLabel(entry, effective)
    ).then((accepted) => {
      // A refused pick keeps the picker open, so the user never sends believing it took.
      if (accepted && close) {
        onClose()
      }
    })
  }
  return (
    <AgentLaunchSetupPanel
      entry={entry}
      mode="select"
      draft={setup.draft}
      getDraft={setup.getDraft}
      disabled={disabled}
      autoFocus
      onDraftChange={(next, edit) => {
        const previousEffort = setup.getDraft()?.choices.options?.effort
        setup.change(next)
        if (edit === 'choice' || edit === 'speed') {
          const effortPicked = edit === 'choice' && next.choices.options?.effort !== previousEffort
          commitDraft(next, effortPicked)
        }
      }}
      onPickModel={(next, close) => {
        setup.change(next)
        commitDraft(next, close)
      }}
      onUse={(next) => {
        commitDraft(next, true)
        return true
      }}
    >
      {entry.surfaces.includes('chat') ? (
        <div className="flex items-center justify-end border-t border-border px-2.5 py-2">
          <Button
            type="button"
            size="xs"
            disabled={disabled}
            onClick={() => {
              const current = setup.getDraft()
              if (current) {
                commitDraft(current, true)
              }
            }}
          >
            {t('components.native-chat.harnessSwitch.switchTo', 'Switch to {{agent}}', {
              agent: entry.label
            })}
          </Button>
        </div>
      ) : null}
    </AgentLaunchSetupPanel>
  )
}
