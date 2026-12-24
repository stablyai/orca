import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse, type ParseError } from 'jsonc-parser'
import type { HooksConfig } from '../../agent-hooks/installation/configuration/hook-config-schema'
import { isPlainObject } from '../../agent-hooks/installation/configuration/hooks-json-read'
import {
  CLAUDE_AGENT_VIEW_COMMAND,
  CLAUDE_AGENT_VIEW_SHORTCUTS,
  normalizeClaudeAgentViewChord
} from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import { editJsoncPath } from '../../../shared/json/jsonc-edit'
import { withoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import type { OwnedBindingRemoval } from './agent-view-binding-plan'

export function parseClaudeAgentViewBindings(text: string | null): HooksConfig | null {
  if (text === null) {
    return {}
  }
  const errors: ParseError[] = []
  const config: unknown = parse(withoutByteOrderMark(text), errors, { allowTrailingComma: true })
  return errors.length === 0 && isPlainObject(config) ? config : null
}

export function claudeAgentViewChord(text: string): string | undefined {
  const config = parseClaudeAgentViewBindings(text)
  if (!Array.isArray(config?.bindings)) {
    return undefined
  }
  for (const { chord } of CLAUDE_AGENT_VIEW_SHORTCUTS) {
    let action: unknown
    for (const block of config.bindings) {
      if (!isPlainObject(block) || !isPlainObject(block.bindings)) {
        continue
      }
      if (block.context !== 'Chat' && block.context !== 'Global') {
        continue
      }
      for (const [key, value] of Object.entries(block.bindings)) {
        if (normalizeClaudeAgentViewChord(key) === normalizeClaudeAgentViewChord(chord)) {
          action = value
        }
      }
    }
    if (action === `command:${CLAUDE_AGENT_VIEW_COMMAND}`) {
      return chord
    }
  }
  return undefined
}

export function removeClaudeAgentViewBindings(
  original: string,
  removals: readonly OwnedBindingRemoval[]
): string {
  let text = original
  // Descending block indices keep earlier offsets and array positions intact across cuts.
  const sorted = [...removals].sort((a, b) => b.index - a.index)
  for (const { index, chord } of sorted) {
    text = editJsoncPath(
      text,
      chord !== undefined ? ['bindings', index, 'bindings', chord] : ['bindings', index],
      undefined
    )
  }
  return text
}

export function serializeClaudeAgentViewBindings(
  original: string | null,
  next: HooksConfig
): string {
  if (original === null) {
    return `${JSON.stringify(next, null, 2)}\n`
  }
  const previous = parseClaudeAgentViewBindings(original)
  if (JSON.stringify(previous) === JSON.stringify(next)) {
    return original
  }
  if (!Array.isArray(previous?.bindings) || !Array.isArray(next.bindings)) {
    return editJsoncPath(original, ['bindings'], next.bindings)
  }
  let text = original
  for (let index = previous.bindings.length; index < next.bindings.length; index++) {
    text = editJsoncPath(text, ['bindings', -1], next.bindings[index])
  }
  return text
}

/** The chord this config binds now: null when the binding is gone, undefined when unreadable. */
export async function readClaudeAgentViewChord(
  configDir: string
): Promise<string | null | undefined> {
  let text: string
  try {
    text = await readFile(join(configDir, 'keybindings.json'), 'utf8')
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT' ? null : undefined
  }
  // A half-written edit does not parse; that says nothing about the binding.
  return parseClaudeAgentViewBindings(text) ? (claudeAgentViewChord(text) ?? null) : undefined
}
