import { isPlainRecord } from '#shared/validation/plain-record'
import {
  planOwnedBindingRemoval,
  withClaudeAgentViewShortcut
} from '../../../claude/agent-view/agent-view-binding-plan'
import {
  parseClaudeAgentViewBindings,
  removeClaudeAgentViewBindings,
  serializeClaudeAgentViewBindings
} from '../../../claude/agent-view/agent-view-keybindings'
import type { ClaudeProfileRead } from '../claude-profile-paths'
import { ClaudeProfileSurfaceError } from '../claude-profile-report'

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

/** A marker alone can mean the user deleted the shortcut. Never recreate it during sync. */
export function keepAccountShortcut(
  personal: Buffer,
  current: Buffer,
  marker: ClaudeProfileRead<Record<string, unknown>>
): Buffer {
  if (marker.kind !== 'present' || marker.value.setup !== 'attempted') {
    return personal
  }
  const binding = marker.value.binding
  if (!isPlainRecord(binding) || binding.context !== 'Chat' || typeof binding.chord !== 'string') {
    return personal
  }
  const account = parseClaudeAgentViewBindings(current.toString('utf8'))
  if (!account || !planOwnedBindingRemoval(account, marker.value).removals.length) {
    return personal
  }
  const raw = personal.toString('utf8')
  const incoming = parseClaudeAgentViewBindings(raw)
  const merged = incoming && withClaudeAgentViewShortcut(incoming, binding.chord)
  if (!merged) {
    throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude keybindings are unreadable')
  }
  return Buffer.from(serializeClaudeAgentViewBindings(raw, merged))
}
