import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'

/** What a chat's first launch settled: the endpoint profile it runs on (null: its own configuration) and whether it was unattended. Later launches reuse it, so a later selection never moves an existing chat. The profile id is not a secret. */
export type EndpointProfileSessionBinding = { profileId: string | null; unattended: boolean }

export type EndpointProfileBindResult = {
  /** Null when the bindings could not be read: the chat then launches without a profile. */
  binding: EndpointProfileSessionBinding | null
  /** Why the chat launches without its profile; safe to show. */
  notice?: string
}

type Bindings = Record<string, EndpointProfileSessionBinding>
type Store = { bindings: Bindings; pending: Set<string> }

let loading: Promise<Store> | undefined
let queue: Promise<unknown> = Promise.resolve()

function bindingsFile(): string {
  return join(getAppEnvironment().getPath('userData'), 'endpoint-profile-session-bindings.json')
}

/** Only a missing file is an empty store; any other failure throws and is retried by the next launch, so a later write never replaces a file that could not be read. */
async function load(): Promise<Store> {
  const bindings: Bindings = {}
  let text: string
  try {
    text = await readFile(bindingsFile(), 'utf8')
  } catch (error) {
    if (isPlainObject(error) && error.code === 'ENOENT') {
      return { bindings, pending: new Set() }
    }
    throw error
  }
  const parsed: unknown = JSON.parse(text)
  if (!isPlainObject(parsed)) {
    throw new Error('Endpoint profile bindings are not an object')
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (isPlainObject(value) && typeof value.unattended === 'boolean') {
      const { profileId } = value
      if (profileId === null || typeof profileId === 'string') {
        bindings[key] = { profileId, unattended: value.unattended }
      }
    }
  }
  return { bindings, pending: new Set() }
}

function loadStore(): Promise<Store> {
  loading ??= load().catch((error: unknown) => {
    loading = undefined
    throw error
  })
  return loading
}

async function persist(bindings: Bindings): Promise<void> {
  const file = bindingsFile()
  const temporary = `${file}.${randomUUID()}.tmp`
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(temporary, JSON.stringify(bindings), { mode: 0o600 })
  await rename(temporary, file)
}

const UNREADABLE_NOTICE =
  'Orca could not read which endpoint profile this chat uses, so it starts on the agent’s own configuration.'
const UNSAVED_NOTICE =
  'Orca could not save which endpoint profile this chat uses, so it starts on the agent’s own configuration.'

function bindOnce(
  sessionId: string,
  first: () => EndpointProfileSessionBinding
): Promise<EndpointProfileBindResult> {
  const run = async (): Promise<EndpointProfileBindResult> => {
    let store: Store
    try {
      store = await loadStore()
    } catch {
      return { binding: null, notice: UNREADABLE_NOTICE }
    }
    if (store.pending.size > 0) {
      // Bindings an earlier write could not save are written with the next one.
      try {
        await persist(store.bindings)
        store.pending.clear()
      } catch {
        // Still pending; those chats keep launching without a profile.
      }
    }
    const existing = store.bindings[sessionId]
    if (existing) {
      return store.pending.has(sessionId)
        ? { binding: existing, notice: UNSAVED_NOTICE }
        : { binding: existing }
    }
    const made = first()
    try {
      await persist({ ...store.bindings, [sessionId]: made })
      store.bindings[sessionId] = made
      return { binding: made }
    } catch {
      // Safer than launching on a profile with no durable record: the chat stays on its own configuration, which is remembered in memory and saved as soon as a write succeeds.
      const fallback = { profileId: null, unattended: made.unattended }
      store.bindings[sessionId] = fallback
      store.pending.add(sessionId)
      return { binding: fallback, notice: UNSAVED_NOTICE }
    }
  }
  const result = queue.then(run, run)
  queue = result.catch(() => undefined)
  return result
}

/** The chat's binding, made from `first()` when this is its first launch. Never throws. */
export function bindEndpointProfileSession(
  sessionId: string,
  first: () => EndpointProfileSessionBinding
): Promise<EndpointProfileBindResult> {
  return bindOnce(sessionId, first)
}

/** Test seam: forget the loaded bindings so the next call reads the file again. */
export function resetEndpointProfileSessionBindingsForTests(): void {
  loading = undefined
  queue = Promise.resolve()
}
