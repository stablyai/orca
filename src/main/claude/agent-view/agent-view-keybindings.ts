import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser'
import type { HooksConfig } from '../../agent-hooks/installation/configuration/hook-config-schema'
import { isPlainObject } from '../../agent-hooks/installation/configuration/hooks-json-read'
import {
  CLAUDE_AGENT_VIEW_COMMAND,
  CLAUDE_AGENT_VIEW_SHORTCUTS,
  normalizeClaudeAgentViewChord
} from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import { withoutByteOrderMark } from '../../../shared/text/byte-order-mark'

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

export function serializeClaudeAgentViewBindings(
  original: string | null,
  next: HooksConfig
): string {
  if (original === null) {
    return `${JSON.stringify(next, null, 2)}\n`
  }
  const previous = parseClaudeAgentViewBindings(original)
  const options = { formattingOptions: { insertSpaces: true, tabSize: 2 } }
  if (JSON.stringify(previous) === JSON.stringify(next)) {
    return original
  }
  if (!Array.isArray(previous?.bindings) || !Array.isArray(next.bindings)) {
    return applyEdits(original, modify(original, ['bindings'], next.bindings, options))
  }
  let text = original
  let afterIndex = 0
  const removed: number[] = []
  for (let index = 0; index < previous.bindings.length; index++) {
    const before = previous.bindings[index]
    const after = next.bindings[afterIndex]
    if (
      isPlainObject(before) &&
      isPlainObject(before.bindings) &&
      Object.keys(before).every((key) => key === 'context' || key === 'bindings') &&
      JSON.stringify(before) !== JSON.stringify(after) &&
      previous.bindings.length > next.bindings.length &&
      (!isPlainObject(after) ||
        before.context !== after.context ||
        Object.keys(before.bindings).every(
          (key) => !isPlainObject(after.bindings) || !(key in after.bindings)
        ))
    ) {
      removed.push(index)
      continue
    }
    if (
      isPlainObject(before) &&
      isPlainObject(before.bindings) &&
      isPlainObject(after) &&
      isPlainObject(after.bindings)
    ) {
      for (const key of Object.keys(before.bindings)) {
        if (!(key in after.bindings)) {
          text = applyEdits(
            text,
            modify(text, ['bindings', index, 'bindings', key], undefined, options)
          )
        }
      }
    }
    afterIndex++
  }
  for (let at = removed.length - 1; at >= 0; at--) {
    const index = removed[at]
    text = applyEdits(text, modify(text, ['bindings', index], undefined, options))
  }
  for (let index = afterIndex; index < next.bindings.length; index++) {
    text = applyEdits(text, modify(text, ['bindings', -1], next.bindings[index], options))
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
