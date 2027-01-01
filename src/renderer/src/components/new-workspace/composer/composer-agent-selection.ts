import {
  savedChatPickOptions,
  type AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import { parseRoutableExecutionHostId } from '#shared/execution-host/execution-host'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  customAgentLaunchInputs,
  quickWorkspacePickerInputs
} from '@/lib/workspace/creation/quick-workspace-agent-selection'
import { baseChatOptions, type ComposerAgentPick } from './composer-modal-data'

export type ComposerAgentSelection = {
  pick?: ComposerAgentPick
  saved: boolean
  /** Only the live picker has the base agent's defaults. Keep them out of saved drafts. */
  entry?: AgentPickerEntry
}

export function selectComposerAgent(
  pick: Omit<ComposerAgentPick, 'launch'>,
  entry?: AgentPickerEntry
): ComposerAgentSelection {
  const { draft, target, agentCopy } = pick
  const defaults =
    draft?.surface === 'chat' && draft.choices.model && entry
      ? savedChatPickOptions(entry, draft)
      : pick[baseChatOptions]
  const launch =
    draft && target?.hostId
      ? pick.agent && !isTuiAgent(pick.agent)
        ? customAgentLaunchInputs(draft)
        : quickWorkspacePickerInputs(
            draft,
            entry,
            parseRoutableExecutionHostId(target.hostId)?.id,
            agentCopy,
            defaults
          )
      : undefined
  return { pick: { ...pick, launch, [baseChatOptions]: defaults }, entry, saved: false }
}

/** Rebuild the inputs for this copy and let its own default decide the surface. */
export function pickForCopy(
  selection: ComposerAgentSelection | undefined,
  {
    agent,
    agentCopy,
    target,
    draft
  }: Pick<ComposerAgentPick, 'agent' | 'agentCopy' | 'target' | 'draft'>
): ComposerAgentSelection {
  return selectComposerAgent(
    {
      agent,
      agentCopy,
      target,
      draft,
      [baseChatOptions]: draft ? selection?.pick?.[baseChatOptions] : undefined
    },
    draft ? selection?.entry : undefined
  )
}
