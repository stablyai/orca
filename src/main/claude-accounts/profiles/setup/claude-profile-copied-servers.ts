import { readFile } from 'node:fs/promises'
import { parseJsonWithoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { writePluginFileAtomically } from '../../../plugins/installation/plugin-atomic-file-write'
import { isRecord } from './claude-profile-private-settings'
import { digestSettings, digestValue } from './claude-profile-settings-digests'

/** Digests of the project MCP servers last copied from the default config, by project path and name. */
export async function readCopiedServers(record: string): Promise<Record<string, unknown>> {
  try {
    const value: unknown = parseJsonWithoutByteOrderMark(await readFile(record, 'utf8'))
    return isRecord(value) ? value : {}
  } catch {
    // Without a record every account server counts as the account's own.
    return {}
  }
}

export async function saveCopiedServers(
  record: string,
  last: Record<string, unknown>,
  shared: Record<string, unknown>
): Promise<void> {
  const next = { ...last }
  for (const [path, entry] of Object.entries(isRecord(shared.projects) ? shared.projects : {})) {
    if (isRecord(entry) && isRecord(entry.mcpServers)) {
      next[path] = digestSettings(entry.mcpServers)
      if (Object.keys(entry.mcpServers).length === 0) {
        delete next[path]
      }
    }
  }
  const serialized = JSON.stringify(next)
  if (serialized !== JSON.stringify(last)) {
    await writePluginFileAtomically(record, `${serialized}\n`, { mode: 0o600 })
  }
}

/** Leaves out unedited copies, so one the default has since removed goes too. */
export function withoutCopiedServers(own: unknown, copied: unknown): Record<string, unknown> {
  if (!isRecord(own)) {
    return {}
  }
  return isRecord(copied)
    ? Object.fromEntries(
        Object.entries(own).filter(([name, server]) => copied[name] !== digestValue(server))
      )
    : own
}
