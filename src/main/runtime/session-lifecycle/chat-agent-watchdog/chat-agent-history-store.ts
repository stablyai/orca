import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const STORE_FILE = 'chat-agent-history.json'
const MAX_CHATS = 64

type SavedHistory = { sessionId: string; text: string; savedAt: number }

/** Orca's own copy of each chat's history excerpt, so a restart can carry it after the agent's session file is gone. */
export class ChatAgentHistoryStore {
  private entries: Promise<Map<string, SavedHistory>> | null = null
  private saving: Promise<void> = Promise.resolve()
  /** The file may still hold entries the map dropped, so the next retain writes even with nothing to remove. */
  private unsaved = false

  constructor(private readonly userDataPath: string) {}

  async get(paneKey: string): Promise<SavedHistory | null> {
    return (await this.load().catch(() => null))?.get(paneKey) ?? null
  }

  /** Whether the excerpt reached the file. */
  async put(paneKey: string, history: SavedHistory): Promise<boolean> {
    const entries = await this.load().catch(() => null)
    if (!entries) {
      return false
    }
    entries.delete(paneKey)
    entries.set(paneKey, history)
    for (const key of entries.keys()) {
      if (entries.size <= MAX_CHATS) {
        break
      }
      entries.delete(key)
    }
    return this.write(entries)
  }

  /** Keeps only the open chats' entries saved since `savedSince`; writes when one goes or a write failed. */
  async retain(open: ReadonlySet<string>, savedSince: number): Promise<void> {
    const entries = await this.load().catch(() => null)
    if (!entries) {
      return
    }
    let removed = false
    for (const [paneKey, history] of entries) {
      if (!open.has(paneKey) || history.savedAt < savedSince) {
        entries.delete(paneKey)
        removed = true
      }
    }
    if (removed || this.unsaved) {
      await this.write(entries)
    }
  }

  private async write(entries: ReadonlyMap<string, SavedHistory>): Promise<boolean> {
    const contents = JSON.stringify(Object.fromEntries(entries))
    const target = join(this.userDataPath, STORE_FILE)
    const temp = `${target}.${process.pid}.tmp`
    const saved = this.saving.then(async () => {
      await writeFile(temp, contents, { mode: 0o600 })
      await rename(temp, target)
      return true
    })
    // A full or read-only disk loses only the excerpt; the agent's own file may still be there.
    const settled = saved.catch(() => false)
    this.saving = settled.then((ok) => {
      this.unsaved = !ok
    })
    return settled
  }

  private load(): Promise<Map<string, SavedHistory>> {
    this.entries ??= readFile(join(this.userDataPath, STORE_FILE), 'utf8')
      .then((raw) => {
        const parsed: unknown = JSON.parse(raw)
        const entries = new Map<string, SavedHistory>()
        if (parsed && typeof parsed === 'object') {
          for (const [paneKey, value] of Object.entries(parsed)) {
            if (isSavedHistory(value)) {
              entries.set(paneKey, value)
            }
          }
        }
        return entries
      })
      .catch((error: unknown) => {
        if (errnoCodeOrUnknown(error) === 'ENOENT' || error instanceof SyntaxError) {
          return new Map<string, SavedHistory>()
        }
        // An unreadable file is retried next time: saving over it would drop every other chat's excerpt.
        this.entries = null
        throw error
      })
    return this.entries
  }
}

function isSavedHistory(value: unknown): value is SavedHistory {
  return (
    !!value &&
    typeof value === 'object' &&
    'sessionId' in value &&
    'text' in value &&
    'savedAt' in value &&
    typeof value.sessionId === 'string' &&
    typeof value.text === 'string' &&
    typeof value.savedAt === 'number'
  )
}
