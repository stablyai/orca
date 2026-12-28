import { resolveQuickCreateLinkedWorkItemPrompt } from '@/lib/work-items/linked-work-item-context'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { QuickSubmitOptions } from './quick-creation-request'

/** The quick-create prompt, with a plugin task's start prompt appended when an agent runs it. */
export function resolveQuickCreatePromptForAgent(
  linkedWorkItem: Parameters<typeof resolveQuickCreateLinkedWorkItemPrompt>[0],
  note: string,
  agent: TuiAgent | null,
  pluginTask: Pick<QuickSubmitOptions, 'agentDraft'> | undefined,
  typedPrompt = ''
): ReturnType<typeof resolveQuickCreateLinkedWorkItemPrompt> {
  // Why: without an agent there is nothing to type a plugin task's prompt into.
  const agentDraft = agent ? pluginTask?.agentDraft : null
  return resolveQuickCreateLinkedWorkItemPrompt(linkedWorkItem, note, typedPrompt, agentDraft)
}
