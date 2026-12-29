import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  removeFolderContextFile,
  writeFolderContextFile
} from '../acp/launch/acp-folder-context-file'
import type { AcpInstructionsLaunch } from '../acp/launch/acp-instructions'
import { botsRootFolder } from '../bots/workspaces/bot-home'
import { managedBotHomeOutsideGit } from '../bots/workspaces/managed-bot-home'

type Owner = { text: string; count: number; beforeMode?: number }
const owners = new Map<string, Owner>()
const pending = new Map<string, Promise<void>>()

async function inHome<T>(home: string, operation: () => Promise<T>): Promise<T> {
  const previous = pending.get(home) ?? Promise.resolve()
  const result = previous.then(operation)
  const tail = result.then(
    () => undefined,
    () => undefined
  )
  pending.set(home, tail)
  try {
    return await result
  } finally {
    if (pending.get(home) === tail) {
      pending.delete(home)
    }
  }
}

// Doubao rereads AGENTS.md each turn. Even a worker with no rules needs the file kept free of another chat's rules.
export async function deliverDoubaoBotInstructions(
  { cwd, text: raw }: { cwd: string; text: string },
  botsRoot = botsRootFolder()
): Promise<AcpInstructionsLaunch> {
  const text = raw.trim() ? raw : ''
  const home = await managedBotHomeOutsideGit(cwd, botsRoot)
  if (!home) {
    if (!text) {
      return {}
    }
    throw new Error('Doubao standing instructions require an Orca bot home outside Git')
  }

  return inHome(home, async () => {
    const active = owners.get(home)
    if (active && active.text !== text) {
      throw new Error(
        'Cannot overwrite AGENTS.md for an active Doubao session with different instructions'
      )
    }
    const owner: Owner = active ?? { text, count: 0 }
    if (text) {
      if (!active) {
        const before = await lstat(join(home, 'AGENTS.md')).catch(() => null)
        owner.beforeMode = before?.mode
      }
      if (!(await writeFolderContextFile(home, 'AGENTS.md', 'Doubao', text))) {
        throw new Error('Doubao could not write standing instructions to AGENTS.md')
      }
    } else if (!active) {
      await removeFolderContextFile(home, 'AGENTS.md', 'Doubao')
    }
    owner.count++
    owners.set(home, owner)
    let released = false
    return {
      release: () =>
        inHome(home, async () => {
          if (released) {
            return
          }
          released = true
          if (--owner.count === 0) {
            owners.delete(home)
            if (text && (await managedBotHomeOutsideGit(cwd, botsRoot)) === home) {
              await removeFolderContextFile(home, 'AGENTS.md', 'Doubao', owner.beforeMode)
            }
          }
        })
    }
  })
}
