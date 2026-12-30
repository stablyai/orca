import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { isPlainRecord } from '#shared/validation/plain-record'
import { hasErrorCode } from '#shared/errors/errno-code'

/** What a chat's first launch settled: the endpoint profile it runs on (null: its own configuration) and whether it was unattended. Later launches reuse it, so a later selection never moves an existing chat. The profile id is not a secret. */
export type EndpointProfileSessionBinding = {
  profileId: string | null
  unattended: boolean
  /** Whether its latest launch got the profile's key. */
  keyed?: boolean
}

type Bindings = Record<string, EndpointProfileSessionBinding>

let loaded: Promise<Bindings> | undefined
let writes: Promise<unknown> = Promise.resolve()

function bindingsFile(): string {
  return join(getAppEnvironment().getPath('userData'), 'endpoint-profile-session-bindings.json')
}

async function load(): Promise<Bindings> {
  const bindings: Bindings = {}
  let raw: string
  try {
    raw = await readFile(bindingsFile(), 'utf8')
  } catch (error) {
    // No file yet: nothing has launched. Any other failure is thrown, so no reader takes an
    // unreadable store for an empty one and no write replaces it.
    if (hasErrorCode(error, 'ENOENT')) {
      return bindings
    }
    throw error
  }
  const parsed: unknown = JSON.parse(raw)
  for (const [key, value] of Object.entries(isPlainRecord(parsed) ? parsed : {})) {
    if (isPlainRecord(value) && typeof value.unattended === 'boolean') {
      const { profileId } = value
      if (profileId === null || typeof profileId === 'string') {
        bindings[key] = {
          profileId,
          unattended: value.unattended,
          ...(typeof value.keyed === 'boolean' ? { keyed: value.keyed } : {})
        }
      }
    }
  }
  return bindings
}

/** The loaded store; a failed read is not kept, so the next caller reads the file again. */
function loadedBindings(): Promise<Bindings> {
  loaded ??= load().catch((error: unknown) => {
    loaded = undefined
    throw error
  })
  return loaded
}

async function persist(bindings: Bindings): Promise<void> {
  const file = bindingsFile()
  const temporary = `${file}.${randomUUID()}.tmp`
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(temporary, JSON.stringify(bindings), { mode: 0o600 })
  await rename(temporary, file)
}

/** The chat's binding, made from `first()` when this is its first launch. Throws when the store cannot
 *  be read; a store that cannot be written still binds for this run. */
export async function bindEndpointProfileSession(
  sessionId: string,
  first: () => EndpointProfileSessionBinding
): Promise<EndpointProfileSessionBinding> {
  const bindings = await loadedBindings()
  const existing = bindings[sessionId]
  if (existing) {
    return existing
  }
  const made = first()
  bindings[sessionId] = made
  writes = writes.then(() => persist(bindings)).catch(() => undefined)
  await writes
  return made
}

/** The chat's binding if it has launched; never binds it. */
export async function readEndpointProfileSessionBinding(
  sessionId: string
): Promise<EndpointProfileSessionBinding | undefined> {
  return (await loadedBindings())[sessionId]
}

/** Records whether this launch of the chat got its bound profile's key, which its process keeps. */
export async function noteEndpointProfileSessionLaunch(
  sessionId: string,
  keyed: boolean
): Promise<void> {
  const bindings = await loadedBindings()
  const existing = bindings[sessionId]
  if (!existing || (existing.keyed === true) === keyed) {
    return
  }
  bindings[sessionId] = { ...existing, keyed }
  writes = writes.then(() => persist(bindings)).catch(() => undefined)
  await writes
}

/** A terminal's binding key; daemon terminals keep their spawn env across app restarts. */
export function terminalEndpointProfileBindingKey(ptyId: string): string {
  return `terminal:${ptyId}`
}

/** Records the profile whose key a terminal's spawn env got, or that it got none. */
export async function recordEndpointProfileTerminalLaunch(
  ptyId: string,
  profileId: string | null
): Promise<void> {
  const bindings = await loadedBindings()
  const key = terminalEndpointProfileBindingKey(ptyId)
  if (profileId === null && !bindings[key]) {
    return
  }
  if (profileId === null) {
    delete bindings[key]
    writes = writes.then(() => persist(bindings)).catch(() => undefined)
    await writes
    return
  }
  const binding = { profileId, unattended: false, keyed: true }
  bindings[key] = binding
  // Thrown to the launch, which then withholds the key: a daemon terminal outlives a restart, and
  // only its saved binding then says it holds the key.
  const write = writes.then(() => persist(bindings))
  writes = write.catch(() => undefined)
  try {
    await write
  } catch (error) {
    if (bindings[key] === binding) {
      delete bindings[key]
    }
    throw error
  }
}

/** Test seam: forget the loaded bindings so the next call reads the file again. */
export function resetEndpointProfileSessionBindingsForTests(): void {
  loaded = undefined
}
