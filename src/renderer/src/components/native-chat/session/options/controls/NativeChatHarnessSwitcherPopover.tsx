import { useMemo, useState } from 'react'
import {
  AgentLaunchPickerDropdown,
  type AgentLaunchPickerDropdownPick
} from '../../../../agent/AgentLaunchPickerDropdown'
import { useAgentPickerDraftScope } from '../../../../agent/agent-launch-picker-drafts'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentPickerEffectiveChoices } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-effective-choices'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'
import { HarnessPendingSwitchNotice } from './HarnessPendingSwitchNotice'
import { useHarnessSwitcherEntries } from './HarnessSwitcherEntries'
import {
  buildHarnessSwitcherChatEntries,
  harnessSwitcherValue,
  liveHarnessOptionWrites,
  switchModelLabel,
  switchOptionsFromChoices
} from './native-chat-harness-switcher-options'

type Agent = AgentPickerEntry['agent']

type NativeChatHarnessSwitcherPopoverProps = {
  harnessSwitch: NativeChatHarnessSwitchControl
  model: SessionOptionDescriptor
  options: readonly SessionOptionDescriptor[]
  onSetOption: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void
  onClose: () => void
  onNotePick: () => void
}

// Whole model rows, so the list never ends on a cut-off row.
const COMPOSER_ROW_PX = 36

function HarnessSwitcherBody({
  entries,
  harnessSwitch,
  model,
  options,
  onSetOption,
  onClose,
  onNotePick,
  onPaneChange
}: NativeChatHarnessSwitcherPopoverProps & {
  entries: AgentPickerEntry[]
  onPaneChange: (agent: Agent) => void
}): React.JSX.Element {
  const draftScope = useAgentPickerDraftScope()
  const { activeAgent, selectedAgent, pickedTargetSelection } = harnessSwitch
  const chatEntries = useMemo(
    () => buildHarnessSwitcherChatEntries(entries, activeAgent, selectedAgent),
    [entries, activeAgent, selectedAgent]
  )
  const live = useMemo(() => [model, ...options], [model, options])
  const value = useMemo(
    () => harnessSwitcherValue(pickedTargetSelection, activeAgent, live),
    [pickedTargetSelection, activeAgent, live]
  )
  // Every pick goes on the draft the next send carries; the running agent's also applies now.
  // The surface (Enter, Use) is ignored: the composer only closes, it never opens anything.
  const pick: AgentLaunchPickerDropdownPick = (agent, draft, entry) => {
    onNotePick()
    const choices = draft && entry ? agentPickerEffectiveChoices(entry, draft) : draft?.choices
    const picked = choices ? switchOptionsFromChoices(choices) : undefined
    if (agent !== activeAgent) {
      const label = entry && choices ? switchModelLabel(entry, choices) : undefined
      void harnessSwitch.switchTo(agent, picked, label)
      return
    }
    void harnessSwitch.switchTo(agent)
    for (const [row, next] of liveHarnessOptionWrites(picked, live)) {
      onSetOption(row, next)
    }
  }
  return (
    <AgentLaunchPickerDropdown
      entries={chatEntries}
      agent={isTuiAgent(selectedAgent) ? selectedAgent : null}
      value={value}
      draftScope={draftScope}
      disabled={harnessSwitch.switching}
      selectAgentOnTab
      rowPx={COMPOSER_ROW_PX}
      onPaneChange={onPaneChange}
      onPick={pick}
      onClose={onClose}
      footer={<HarnessPendingSwitchNotice harnessSwitch={harnessSwitch} onNotePick={onNotePick} />}
    />
  )
}

function ObservedHarnessSwitcherBody(
  props: NativeChatHarnessSwitcherPopoverProps & {
    paneAgent: Agent | undefined
    onPaneChange: (agent: Agent) => void
  }
): React.JSX.Element {
  const entries = useHarnessSwitcherEntries(props.harnessSwitch, props.paneAgent)
  return <HarnessSwitcherBody {...props} entries={entries} />
}

/** The launch picker as the composer's agent and model pick; mounted only while open. */
export function NativeChatHarnessSwitcherPopover(
  props: NativeChatHarnessSwitcherPopoverProps
): React.JSX.Element {
  const [paneAgent, setPaneAgent] = useState<Agent>()
  return props.harnessSwitch.entries ? (
    <HarnessSwitcherBody
      {...props}
      entries={props.harnessSwitch.entries}
      onPaneChange={setPaneAgent}
    />
  ) : (
    <ObservedHarnessSwitcherBody {...props} paneAgent={paneAgent} onPaneChange={setPaneAgent} />
  )
}
