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
const Entry = z.object({
  target: z.object({ runId: RunId, workspaceId: WorkspaceId, sandboxId: SandboxId.optional() }),
  /** "user/org": the account and team that opened it. */
  owner: z.string().min(1).max(300)
})

/** A remembered workspace and the account and team that opened it. */
export type OwnedTarget = { target: BotWorkspaceTarget; owner: string }

export type BotWorkspaceStore = {
  load(): Promise<Map<string, OwnedTarget>>
  /** Null forgets the sandbox. Writes are serialized; a crash mid-write keeps the old file. */
  set(sandboxId: string, entry: OwnedTarget | null): Promise<void>
}

export function createBotWorkspaceStore(userDataPath: string): BotWorkspaceStore {
  const file = join(userDataPath, FILE)
  let writing: Promise<void> = Promise.resolve()

  async function read(): Promise<Map<string, OwnedTarget>> {
    const entries = new Map<string, OwnedTarget>()
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [sandboxId, value] of Object.entries(parsed)) {
          const entry = Entry.safeParse(value)
          if (SandboxId.safeParse(sandboxId).success && entry.success) {
            entries.set(sandboxId, entry.data)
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
    set(sandboxId, entry) {
      writing = writing
        .catch(() => undefined)
        .then(async () => {
          const current = await read()
          if (entry) {
            current.set(sandboxId, entry)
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
