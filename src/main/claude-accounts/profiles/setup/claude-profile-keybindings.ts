import { planOwnedBindingRemoval } from '../../../claude/agent-view/agent-view-binding-plan'
import {
  parseClaudeAgentViewBindings,
  removeClaudeAgentViewBindings
} from '../../../claude/agent-view/agent-view-keybindings'
import type { ClaudeProfileRead } from '../claude-profile-paths'

export function personalKeybindings(
  source: Buffer,
  marker: ClaudeProfileRead<Record<string, unknown>>
): Buffer {
  if (marker.kind !== 'present') {
    return source
  }
  const raw = source.toString('utf8')
  const config = parseClaudeAgentViewBindings(raw)
  if (!config) {
    return source
  }
  const { removals } = planOwnedBindingRemoval(config, marker.value)
  return removals.length ? Buffer.from(removeClaudeAgentViewBindings(raw, removals)) : source
}
