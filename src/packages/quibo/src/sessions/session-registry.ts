import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'

const REGISTRY_VERSION = 1

const sessionNameSchema = z.string().min(1).max(200)

const entrySchema = z.object({
  name: sessionNameSchema,
  // Opaque Orca daemon PTY session ID; docs/quibo/DAEMON.md explains why it is never rewritten.
  sessionId: z.string().min(1),
  registeredAt: z.number(),
  updatedAt: z.number()
})

const fileSchema = z.object({
  version: z.literal(REGISTRY_VERSION),
  entries: z.array(entrySchema)
})

const headerSchema = z.object({ version: z.number() })

export type SessionRegistryEntry = z.infer<typeof entrySchema>

export type SessionRegistry = {
  get(name: string): SessionRegistryEntry | undefined
  list(): SessionRegistryEntry[]
  set(name: string, sessionId: string): SessionRegistryEntry
  remove(name: string): boolean
}

export function sessionRegistryPath(userDataDir: string): string {
  return join(userDataDir, 'quibo', 'session-registry.json')
}

/** Single writer per file: concurrent processes would overwrite each other's entries. */
export function openSessionRegistry(
  filePath: string,
  options: { now?: () => number } = {}
): SessionRegistry {
  const now = options.now ?? Date.now
  // Re-read per call, synchronously, so no two mutations in this process can interleave.
  const load = (): Map<string, SessionRegistryEntry> =>
    new Map(readEntries(filePath, now).map((entry) => [entry.name, entry]))
  const save = (entries: Map<string, SessionRegistryEntry>): void =>
    writeEntries(filePath, [...entries.values()])

  return {
    get: (name) => load().get(name),
    list: () => [...load().values()],
    set(name, sessionId) {
      const entries = load()
      const previous = entries.get(name)
      const at = now()
      const entry = entrySchema.parse({
        name,
        sessionId,
        // A new session under the same name restarts its age.
        registeredAt: previous?.sessionId === sessionId ? previous.registeredAt : at,
        updatedAt: at
      })
      entries.set(name, entry)
      save(entries)
      return entry
    },
    remove(name) {
      const entries = load()
      if (!entries.delete(name)) {
        return false
      }
      save(entries)
      return true
    }
  }
}

function readEntries(filePath: string, now: () => number): SessionRegistryEntry[] {
  let text: string
  try {
    text = readFileSync(filePath, 'utf8')
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return []
    }
    // Unreadable is not empty: treating it so would let the next write erase the registry.
    throw error
  }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return quarantine(filePath, now)
  }
  const header = headerSchema.safeParse(data)
  if (header.success && header.data.version > REGISTRY_VERSION) {
    throw new Error(
      `Session registry ${filePath} was written by a newer version (${header.data.version})`
    )
  }
  const parsed = fileSchema.safeParse(data)
  return parsed.success ? parsed.data.entries : quarantine(filePath, now)
}

function errorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

function quarantine(filePath: string, now: () => number): [] {
  renameSync(filePath, `${filePath}.corrupt-${now()}`)
  return []
}

function writeEntries(filePath: string, entries: SessionRegistryEntry[]): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const temporaryPath = `${filePath}.${process.pid}.tmp`
  try {
    const file = openSync(temporaryPath, 'w', 0o600)
    try {
      writeFileSync(file, JSON.stringify({ version: REGISTRY_VERSION, entries }, null, 2))
      fsyncSync(file)
    } finally {
      closeSync(file)
    }
    replaceFile(temporaryPath, filePath)
  } catch (error) {
    rmSync(temporaryPath, { force: true })
    throw error
  }
}

function replaceFile(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to)
      return
    } catch (error) {
      // Windows refuses the rename while a scanner or reader briefly holds the target.
      const code = errorCode(error)
      const busy = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'
      if (process.platform !== 'win32' || !busy || attempt >= 5) {
        throw error
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1))
    }
  }
}
