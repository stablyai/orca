import {
  agentPickerDraft,
  type AgentPickerDraft,
  type AgentPickerDraftOwner,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '#shared/agent-launch/picker/agent-launch-picker'
import { offeredSurface } from './AgentLaunchOpenIn'

type Agent = AgentPickerEntry['agent']

// The form holds one agent's setup, so where each of the others last opened is kept here.
const openedIn = new WeakMap<AgentPickerDraftOwner, Map<Agent, AgentPickerSurface>>()

export function keepOpenedSurface(
  scope: AgentPickerDraftOwner,
  agent: Agent,
  surface: AgentPickerSurface
): void {
  openedIn.set(scope, (openedIn.get(scope) ?? new Map()).set(agent, surface))
}

export function ownDraft(
  entry: AgentPickerEntry,
  value: AgentPickerDraft | undefined,
  scope: AgentPickerDraftOwner
): AgentPickerDraft {
  return value?.agent === entry.agent
    ? { ...value, surface: offeredSurface(entry, value.surface) }
    : agentPickerDraft(entry, offeredSurface(entry, openedIn.get(scope)?.get(entry.agent)))
}
