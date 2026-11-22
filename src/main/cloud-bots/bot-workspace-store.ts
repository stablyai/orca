// The bot workspaces this computer opened after a takeover (sandbox → run and workspace), kept on
// disk so a drop after a restart still checks access first and can say "Your takeover ended".
// Ids only; nothing secret is stored.
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { RunId, WorkspaceId } from '../../shared/cloud-bots/cloud-bots-wire-primitives'
import type { BotWorkspaceTarget } from './bot-workspace-open'

const FILE = 'cloud-bot-workspaces.json'
const SandboxId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const Target = z.object({ runId: RunId, workspaceId: WorkspaceId })

export type BotWorkspaceStore = {
  load(): Promise<Map<string, BotWorkspaceTarget>>
  /** Null forgets the sandbox. Writes are serialized; a crash mid-write keeps the old file. */
  set(sandboxId: string, target: BotWorkspaceTarget | null): Promise<void>
}

export function createBotWorkspaceStore(userDataPath: string): BotWorkspaceStore {
  const file = join(userDataPath, FILE)
  let writing: Promise<void> = Promise.resolve()

  async function read(): Promise<Map<string, BotWorkspaceTarget>> {
    const entries = new Map<string, BotWorkspaceTarget>()
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [sandboxId, value] of Object.entries(parsed)) {
          const target = Target.safeParse(value)
          if (SandboxId.safeParse(sandboxId).success && target.success) {
            entries.set(sandboxId, target.data)
          }
        }
      }
    } catch {
      // Missing or unreadable: no bot workspaces remembered.
    }
    return entries
  }

  return {
    async load() {
      await writing
      return read()
    },
    set(sandboxId, target) {
      writing = writing
        .catch(() => undefined)
        .then(async () => {
          const current = await read()
          if (target) {
            current.set(sandboxId, target)
          } else {
            current.delete(sandboxId)
          }
          const temp = `${file}.${process.pid}.tmp`
          await writeFile(temp, JSON.stringify(Object.fromEntries(current)), { mode: 0o600 })
          await rename(temp, file)
        })
      return writing
    }
  }
}
