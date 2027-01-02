import { readFile } from 'node:fs/promises'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import { writePluginFileAtomically } from '../../../plugins/installation/plugin-atomic-file-write'
import { digestValue } from './claude-profile-setting-entries'
import { digestSettings } from './claude-profile-settings-digests'
import { isPlainRecord } from '#shared/validation/plain-record'

/** Digests of the project MCP servers last copied from the default config, by project path and name. */
export async function readCopiedServers(record: string): Promise<Record<string, unknown>> {
  try {
    const value: unknown = parseJsonWithoutByteOrderMark(await readFile(record, 'utf8'))
    return isPlainRecord(value) ? value : {}
  } catch {
    // Without a record every account server counts as the account's own.
    return {}
  }
}

/** Keeps the digests of a project whose default entry is malformed: only a missing one counts as removed. */
export function nextCopiedServers(
  last: Record<string, unknown>,
  source: Record<string, unknown>,
  shared: Record<string, unknown>
): Record<string, unknown> {
  const { projects = {} } = source
  const next = isPlainRecord(projects)
    ? Object.fromEntries(
        Object.entries(last).filter(
          ([path]) => Object.hasOwn(projects, path) && !isPlainRecord(projects[path])
        )
      )
    : { ...last }
  for (const [path, entry] of Object.entries(
    isPlainRecord(shared.projects) ? shared.projects : {}
  )) {
    if (
      isPlainRecord(entry) &&
      isPlainRecord(entry.mcpServers) &&
      Object.keys(entry.mcpServers).length > 0
    ) {
      next[path] = digestSettings(entry.mcpServers)
    }
  }
  return next
}

export async function saveCopiedServers(
  record: string,
  last: Record<string, unknown>,
  next: Record<string, unknown>
): Promise<void> {
  const serialized = JSON.stringify(next)
  if (serialized !== JSON.stringify(last)) {
    await writePluginFileAtomically(record, `${serialized}\n`, { mode: 0o600 })
  }
}

/** Leaves out unedited copies, so one the default has since removed goes too. */
export function withoutCopiedServers(own: unknown, copied: unknown): Record<string, unknown> {
  if (!isPlainRecord(own)) {
    return {}
  }
  return isPlainRecord(copied)
    ? Object.fromEntries(
        Object.entries(own).filter(([name, server]) => copied[name] !== digestValue(server))
      )
    : own
}
