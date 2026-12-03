import { useMemo, type ReactNode } from 'react'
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
  type LiveHarnessModelPane
} from './native-chat-harness-switcher-options'

/**
 * One agent's models in the switcher, for every agent including the live one, so a switch never
 * swaps list components. Keyed by agent: it stays mounted from browse through switch to live.
 */
export function NativeChatHarnessAgentModelPane({
  entry,
  draftScope,
  pendingSwitch,
  live,
  frame,
  onCommit,
  onClose
}: {
  entry: AgentPickerEntry
  draftScope: AgentPickerDraftOwner
  pendingSwitch: AgentSessionPendingProviderSwitchSummary | undefined
  /** The live session's current choices and how to change them, when this is the active agent. */
  live?: LiveHarnessModelPane
  frame: (pane: ReactNode) => ReactNode
  onCommit: (agent: TuiAgent, options: Record<string, string> | undefined) => void
  onClose: () => void
}): ReactNode {
  const pendingSeed = useMemo(
    () => pendingDraftForEntry(entry, pendingSwitch),
    [entry, pendingSwitch]
  )
  const seed = live?.draft ?? pendingSeed
  // Renders from the seed before its draft record exists, so a switch lands in one commit.
  const setup = useAgentPickerSetup({
    entry,
    initial: seed,
    seed,
    surface: 'chat',
    draftScope,
    mode: 'select',
    open: true
  })
  const commitDraft = (draft: AgentPickerDraft, close: boolean): void => {
    if (live && !live.settable) {
      if (close) {
        onClose()
      }
      return
    }
    const chatDraft: AgentPickerDraft = { ...draft, surface: 'chat' }
    if (!setup.accept(chatDraft, !close)) {
      return
    }
    if (live) {
      live.apply(chatDraft)
    } else {
      onCommit(entry.agent, switchOptionsFromChoices(agentPickerEffectiveChoices(entry, chatDraft)))
    }
    if (close) {
      onClose()
    }
  }
  return (
    <AgentLaunchSetupPanel
      entry={entry}
      mode="select"
      draft={setup.draft}
      getDraft={setup.getDraft}
      autoFocus
      frame={frame}
      onDraftChange={(next, edit) => {
        if (live && !live.settable) {
          return
        }
        const previousEffort = setup.getDraft()?.choices.options?.effort
        setup.change(next)
        if (edit === 'choice' || edit === 'speed') {
          const effortPicked = edit === 'choice' && next.choices.options?.effort !== previousEffort
          commitDraft(next, effortPicked)
        }
      }}
      onPickModel={(next, close) => {
        if (live && !live.settable) {
          return
        }
        setup.change(next)
        commitDraft(next, close)
      }}
      onUse={(next) => {
        commitDraft(next, true)
        return true
      }}
    />
  )
}
