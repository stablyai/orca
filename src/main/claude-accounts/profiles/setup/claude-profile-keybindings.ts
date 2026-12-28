import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isPlainRecord } from '#shared/validation/plain-record'
import { parseHooksJsonText } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJsonAsync } from '../../../agent-hooks/installation/configuration/hooks-json-write-async'
import {
  markerName,
  planOwnedBindingRemoval,
  removedClaudeAgentViewShortcut,
  withClaudeAgentViewShortcut
} from '../../../claude/agent-view/agent-view-binding-plan'
import {
  parseClaudeAgentViewBindings,
  removeClaudeAgentViewBindings,
  serializeClaudeAgentViewBindings
} from '../../../claude/agent-view/agent-view-keybindings'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import type { ClaudeProfileRead } from '../claude-profile-paths'
import { ClaudeProfileSurfaceError } from '../claude-profile-report'

export function personalKeybindings(
  source: Buffer,
  marker: ClaudeProfileRead<Record<string, unknown>>
): { keys: Buffer; removed: boolean } {
  if (marker.kind !== 'present') {
    return { keys: source, removed: false }
  }
  const raw = source.toString('utf8')
  const config = parseClaudeAgentViewBindings(raw)
  if (!config) {
    return { keys: source, removed: false }
  }
  const { removals } = planOwnedBindingRemoval(config, marker.value)
  return removals.length
    ? { keys: Buffer.from(removeClaudeAgentViewBindings(raw, removals)), removed: false }
    : { keys: source, removed: removedClaudeAgentViewShortcut(config, marker.value) }
}

async function readShortcutMarker(dir: string) {
  const path = join(dir, markerName)
  return (await lstatIfPresent(path))?.isFile()
    ? parseHooksJsonText(await readFile(path, 'utf8'))
    : null
}

// Deleting the whole file leaves no source for the usual copy. Keep the account's own keys.
export async function syncMissingKeybindings(
  personalDir: string,
  accountDir: string
): Promise<void> {
  if (await lstatIfPresent(join(personalDir, 'keybindings.json'))) {
    return
  }
  const personal = await readShortcutMarker(personalDir)
  if (!personal || !removedClaudeAgentViewShortcut({}, personal)) {
    return
  }
  const path = join(accountDir, 'keybindings.json')
  if (!(await lstatIfPresent(path))?.isFile()) {
    return
  }
  const marker = await readShortcutMarker(accountDir)
  if (marker?.setup !== 'attempted') {
    return
  }
  const raw = await readFile(path, 'utf8')
  const config = parseClaudeAgentViewBindings(raw)
  if (!config) {
    return
  }
  const plan = planOwnedBindingRemoval(config, marker)
  if (plan.removals.length) {
    await writeHooksJsonAsync(path, plan.config, {
      serialized: removeClaudeAgentViewBindings(raw, plan.removals),
      expectedRaw: raw
    })
  }
}

export function accountKeybindings(
  source: Buffer,
  personalMarker: ClaudeProfileRead<Record<string, unknown>>,
  current: Buffer | undefined,
  marker: ClaudeProfileRead<Record<string, unknown>> | undefined
): Buffer {
  const { keys: personal, removed } = personalKeybindings(source, personalMarker)
  if (!current || removed || marker?.kind !== 'present' || marker.value.setup !== 'attempted') {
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
