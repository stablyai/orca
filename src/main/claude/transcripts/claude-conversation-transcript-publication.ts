import { open, rm } from 'node:fs/promises'
import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import { renameDurable } from '../../filesystem/durable-file-write'

/** Serialize one record at a time, then publish the fsynced file with Windows rename retries. */
export async function publishClaudeConversationTranscript(
  temporaryPath: string,
  destination: string,
  entries: Iterable<SessionStoreEntry>
): Promise<void> {
  const handle = await open(temporaryPath, 'wx', 0o600)
  let published = false
  try {
    try {
      for (const entry of entries) {
        // The SDK appends a custom title even for a rewind with no user rename.
        const row = entry.type === 'custom-title' ? { ...entry, orcaCopyTitle: true } : entry
        await handle.writeFile(`${JSON.stringify(row)}\n`, 'utf8')
      }
      await handle.sync()
    } finally {
      await handle.close()
    }
    await renameDurable(temporaryPath, destination)
    published = true
  } finally {
    if (!published) {
      await rm(temporaryPath, { force: true })
    }
  }
}
