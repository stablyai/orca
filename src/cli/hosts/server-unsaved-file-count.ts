import {
  SERVER_UNSAVED_FILES_METHOD,
  type ServerUnsavedFilesResult
} from '../../shared/remote-runtime/host-catalog/server-unsaved-files'
import type { EnvironmentRemoveResult } from '../runtime/pairing/environments'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

export type ServerUnsavedFileCount = number | 'not-running' | 'unknown'

/** Only the running Orca knows them; not knowing never blocks the removal. */
export async function countServerUnsavedFiles(
  client: RuntimeClient,
  environmentId: string
): Promise<ServerUnsavedFileCount> {
  try {
    const { result } = await client.call<ServerUnsavedFilesResult>(
      SERVER_UNSAVED_FILES_METHOD,
      { environmentId },
      { timeoutMs: 5_000 }
    )
    return result.count
  } catch (error) {
    return error instanceof RuntimeClientError && error.code === 'runtime_unavailable'
      ? 'not-running'
      : 'unknown'
  }
}

export function formatRemovedEnvironment(
  { removed }: EnvironmentRemoveResult,
  unsaved: ServerUnsavedFileCount
): string {
  const lines = [`Removed environment ${removed.name} (${removed.id}).`]
  if (unsaved === 'not-running') {
    lines.push(
      "Orca isn't running. When it starts, it deletes any unsaved edits kept for this server."
    )
  } else if (typeof unsaved === 'number' && unsaved > 0) {
    lines.push(`Discarded unsaved edits in ${unsaved} ${unsaved === 1 ? 'file' : 'files'}.`)
  }
  return lines.join('\n')
}
