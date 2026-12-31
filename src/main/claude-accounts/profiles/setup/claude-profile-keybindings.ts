import {
  withClaudeAgentViewShortcut,
  planOwnedBindingRemoval
} from '../../../claude/agent-view/agent-view-binding-plan'
import {
  claudeAgentViewChord,
  parseClaudeAgentViewBindings,
  removeClaudeAgentViewBindings,
  serializeClaudeAgentViewBindings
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

// A personal keymap update can keep an existing owned shortcut, never create or reclaim one.
export function preserveProfileShortcut(
  desired: Buffer,
  current: Buffer,
  marker: ClaudeProfileRead<Record<string, unknown>>
): Buffer {
  const personal = personalKeybindings(current, marker)
  if (personal === current || marker.kind !== 'present') {
    return desired
  }
  if (personal.equals(desired)) {
    return current
  }
  const raw = desired.toString('utf8')
  const config = parseClaudeAgentViewBindings(raw)
  const chord = claudeAgentViewChord(current.toString('utf8'))
  const next = config && chord ? withClaudeAgentViewShortcut(config, chord) : null
  return next && next !== config && planOwnedBindingRemoval(next, marker.value).removals.length
    ? Buffer.from(serializeClaudeAgentViewBindings(raw, next))
    : desired
}
