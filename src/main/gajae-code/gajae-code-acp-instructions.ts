import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { placeFolderContextForOpen } from '../acp/launch/acp-folder-context-file'
import type { AcpInstructionsDelivery } from '../acp/launch/acp-instructions'

const openingByFolder = new Map<string, { lock: PrioritySemaphore; users: number }>()

async function openWithInstructions(cwd: string, text: string | null) {
  const folder = await realpath(cwd)
  const key = process.platform === 'win32' ? folder.toLowerCase() : folder
  let opening = openingByFolder.get(key)
  if (!opening) {
    opening = { lock: new PrioritySemaphore(1), users: 0 }
    openingByFolder.set(key, opening)
  }
  opening.users++
  const release = await opening.lock.acquire(() => 0)
  const unlock = () => {
    release()
    if (--opening.users === 0) {
      openingByFolder.delete(key)
    }
  }
  try {
    const undo = await placeFolderContextForOpen(
      folder,
      join('.gjc', 'AGENTS.md'),
      'Gajae Code',
      text
    )
    return async () => {
      try {
        await undo()
      } finally {
        unlock()
      }
    }
  } catch (error) {
    unlock()
    throw error
  }
}

// GJC's broker snapshots project rules during open; ACP rejects the CLI system-prompt options.
// Keep the account and broker intact, and remove the workspace block between Orca opens.
export const deliverGajaeCodeInstructions: AcpInstructionsDelivery = {
  eachStart: true,
  launch: async ({ text }) => ({ aroundSessionOpen: (cwd) => openWithInstructions(cwd, text) }),
  withoutText: (cwd) => openWithInstructions(cwd, null)
}
