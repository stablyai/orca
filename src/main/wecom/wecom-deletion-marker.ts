import { createHash } from 'node:crypto'
import { mkdir, stat, rmdir } from 'node:fs/promises'

// The encrypted file may be unreadable. An empty marker contains no credentials or raw bot IDs.
// Only a bot also absent from the committed catalog can be retired during recovery.
function marker(file: string, botId: string): string {
  const hash = createHash('sha256').update(botId).digest('hex')
  return `${file}.remove-${hash}`
}
export async function stageUnreadableRemoval(file: string, botId: string): Promise<void> {
  await mkdir(marker(file, botId), { recursive: true, mode: 0o700 })
}
export async function removalStaged(file: string, botId: string): Promise<boolean> {
  try {
    return (await stat(marker(file, botId))).isDirectory()
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}
export async function finishUnreadableRemoval(file: string, botId: string): Promise<void> {
  await rmdir(marker(file, botId))
}
