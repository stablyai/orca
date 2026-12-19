import { isDeepStrictEqual } from 'node:util'
import { findNodeAtLocation, parseTree } from 'jsonc-parser'
import { editJsoncPath } from '../../../shared/json/jsonc-edit'
import type { HooksConfig } from '../../agent-hooks/installation/configuration/hook-config-schema'
import { isPlainObject } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { removeManagedHooks } from './hook-settings'

/** Same object when none of the hooks are Orca's; drops a hooks key the removal emptied, so a file Orca only added hooks to keeps none. */
export function withoutManagedHooks(config: HooksConfig, scriptFileName: string): HooksConfig {
  const { config: cleaned, changed } = removeManagedHooks(config, scriptFileName)
  if (!changed) {
    return config
  }
  if (cleaned.hooks && Object.keys(cleaned.hooks).length === 0) {
    const { hooks: _emptied, ...rest } = cleaned
    return rest
  }
  return cleaned
}

function keysOf(...objects: Record<string, unknown>[]): Set<string> {
  return new Set(objects.flatMap((object) => Object.keys(object)))
}

// jsonc-parser reformats the whole line an insertion lands on, unfolding a compact neighbour; append pre-formatted text instead.
function appendProperty(raw: string, path: string[], value: unknown): string | null {
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : ''
  const text = raw.slice(bom.length)
  const tree = parseTree(text)
  const parent = tree ? findNodeAtLocation(tree, path.slice(0, -1)) : undefined
  const last = parent?.type === 'object' ? parent.children?.at(-1) : undefined
  if (!last) {
    return null
  }
  const indent = text.slice(text.lastIndexOf('\n', last.offset - 1) + 1, last.offset)
  // Only when the last property starts its own line, so the new one can copy its indent.
  if (indent.trim() !== '') {
    return null
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const body = JSON.stringify(value, null, 2).replaceAll('\n', `${eol}${indent}`)
  const at = last.offset + last.length
  return `${bom}${text.slice(0, at)},${eol}${indent}${JSON.stringify(path.at(-1))}: ${body}${text.slice(at)}`
}

function editSettingsPath(text: string, path: string[], before: unknown, after: unknown): string {
  return (
    (before === undefined && after !== undefined ? appendProperty(text, path, after) : null) ??
    editJsoncPath(text, path, after)
  )
}

/** Edits only what changed into the user's text, keeping their blank lines, order and spacing. */
export function serializeClaudeSettings(
  raw: string | null,
  previous: HooksConfig,
  next: HooksConfig
): string {
  const rewritten = `${JSON.stringify(next, null, 2)}\n`
  if (raw === null || raw.trim() === '') {
    return rewritten
  }
  let text = raw
  for (const key of keysOf(previous, next)) {
    const before = previous[key]
    const after = next[key]
    if (isDeepStrictEqual(before, after)) {
      continue
    }
    // Per event, so a user's own hook events keep their layout too.
    if (key === 'hooks' && isPlainObject(before) && isPlainObject(after)) {
      for (const eventName of keysOf(before, after)) {
        if (!isDeepStrictEqual(before[eventName], after[eventName])) {
          text = editSettingsPath(text, ['hooks', eventName], before[eventName], after[eventName])
        }
      }
      continue
    }
    text = editSettingsPath(text, [key], before, after)
  }
  // editJsoncPath leaves text it cannot parse untouched; a full rewrite still lands the change.
  let edited: unknown
  try {
    edited = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
  } catch {
    return rewritten
  }
  return isDeepStrictEqual(edited, JSON.parse(rewritten)) ? text : rewritten
}
