import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { applyEdits, parseTree, type Edit, type ParseError } from 'jsonc-parser'
import { editJsoncPath, findActiveJsonNode } from '../../../json/jsonc-edit'
import { splitByteOrderMark } from '../../../text/byte-order-mark'
import {
  writeCanonicalOpenCodePluginAtomically,
  writeOverlayOpenCodePluginAtomically
} from './opencode-plugin-atomic-write'

export class InvalidOpenCodeTuiConfigError extends Error {}

/** Computes updated TUI config text with Orca's plugin registered, or null when unchanged. */
export function editOpenCodeTuiConfigText(
  raw: string,
  sourceDir: string,
  entry: string,
  ownership: 'canonical' | 'overlay'
): string | null {
  const { bom, text } = splitByteOrderMark(raw)
  const errors: ParseError[] = []
  const root = parseTree(text, errors, { allowTrailingComma: true })
  if (errors.length || root?.type !== 'object') {
    throw new InvalidOpenCodeTuiConfigError('Cannot register OpenCode TUI plugin in invalid config')
  }
  const list = findActiveJsonNode(root, ['plugin'])
  if (list && list.type !== 'array') {
    throw new InvalidOpenCodeTuiConfigError(
      'Cannot register OpenCode TUI plugin in invalid plugin list'
    )
  }
  const plugin = pathToFileURL(entry).href
  const rebase = (item: string): string =>
    ownership === 'overlay' && /^\.{1,2}[\\/]/.test(item)
      ? pathToFileURL(resolve(sourceDir, item)).href
      : item
  // Edit single elements: replacing the whole list would drop the user's comments inside it.
  const edits: Edit[] = []
  let registered = false
  for (const item of list?.children ?? []) {
    const node = item.type === 'array' ? item.children?.[0] : item
    if (node?.type !== 'string') {
      continue
    }
    const value = rebase(node.value)
    registered ||= node === item && value === plugin
    if (value !== node.value) {
      edits.push({ offset: node.offset, length: node.length, content: JSON.stringify(value) })
    }
  }
  const rebased = applyEdits(text, edits)
  const updated = registered
    ? rebased
    : editJsoncPath(rebased, list ? ['plugin', -1] : ['plugin'], list ? plugin : [plugin])
  return updated === text ? null : bom + updated
}

/** Register 1.x's explicit TUI entry without changing other settings or overlay targets. */
export function registerOpenCodeTuiPlugin(
  configDir: string,
  entry: string,
  ownership: 'canonical' | 'overlay'
): void {
  const configPath =
    ['tui.jsonc', 'tui.json'].map((name) => join(configDir, name)).find(existsSync) ??
    join(configDir, 'tui.json')
  const raw = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '{}\n'
  const sourceDir = existsSync(configPath) ? dirname(realpathSync(configPath)) : configDir
  const next = editOpenCodeTuiConfigText(raw, sourceDir, entry, ownership)
  if (next === null) {
    return
  }
  const write =
    ownership === 'canonical'
      ? writeCanonicalOpenCodePluginAtomically
      : writeOverlayOpenCodePluginAtomically
  write(configPath, next)
}
