import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'

// agy spells a tool's arguments with capitalised keys — `{"Path": …, "Edits": [{"Target",
// "Replacement"}]}` — while every Orca row reads the spellings the other agents send. Aliasing
// them as agy's updates arrive keeps the row label, its path link and its diff card working.

const KEY_ALIASES: Readonly<Record<string, string>> = {
  Path: 'file_path',
  AbsolutePath: 'file_path',
  TargetFile: 'file_path',
  Content: 'content',
  CodeContent: 'content',
  Url: 'url',
  // grep_search's Query, find_by_name's SearchDirectory and Pattern, list_dir's DirectoryPath.
  Query: 'query',
  Pattern: 'pattern',
  SearchDirectory: 'directory',
  DirectoryPath: 'directory',
  Edits: 'edits',
  // replace_file_content's one chunk and multi_replace_file_content's chunk list.
  TargetContent: 'old_string',
  ReplacementContent: 'new_string',
  ReplacementChunks: 'edits'
}

/** One entry of an `Edits` or `ReplacementChunks` array: the text to replace and what replaces it. */
const EDIT_ENTRY_ALIASES: Readonly<Record<string, string>> = {
  Target: 'old_string',
  Replacement: 'new_string',
  TargetContent: 'old_string',
  ReplacementContent: 'new_string'
}

/** An edit sends `Replacement` (the whole file on a rewrite, with `Target` on a replacement);
 *  other tools, such as ask_permission's `{Action, Target, Reason}`, keep their `Target`. */
const EDIT_KEY_ALIASES: Readonly<Record<string, string>> = {
  ...KEY_ALIASES,
  ...EDIT_ENTRY_ALIASES
}

/** The rows read `path` as the file too, so an input that has it needs no `file_path`. */
function hasCanonicalKey(source: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(source, key) || (key === 'file_path' && Object.hasOwn(source, 'path'))
}

function aliasKeys(
  source: Record<string, unknown>,
  aliases: Readonly<Record<string, string>>
): Record<string, unknown> {
  let changed = false
  const aliased: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(source)) {
    const next = Object.hasOwn(aliases, key) ? aliases[key] : undefined
    // A canonical spelling already present wins, so an input sending both keeps its own key.
    if (next === undefined || hasCanonicalKey(source, next)) {
      aliased[key] = value
      continue
    }
    changed = true
    aliased[next] = next === 'edits' ? aliasEdits(value) : value
  }
  return changed ? aliased : source
}

function aliasEdits(value: unknown): unknown {
  return Array.isArray(value)
    ? value.map((entry) => (isRecord(entry) ? aliasKeys(entry, EDIT_ENTRY_ALIASES) : entry))
    : value
}

/** agy's tool input with its capitalised spellings mapped to the ones Orca's rows read. */
export function aliasAntigravityToolInputKeys(input: unknown): unknown {
  if (!isRecord(input)) {
    return input
  }
  return aliasKeys(input, Object.hasOwn(input, 'Replacement') ? EDIT_KEY_ALIASES : KEY_ALIASES)
}
