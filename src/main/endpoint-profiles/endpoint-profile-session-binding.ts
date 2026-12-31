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
  /** Whether a launch got the profile's key. Never cleared: a later launch may only reattach the process that kept it. */
  keyed?: boolean
  /** A terminal's keys from earlier spawns: a spawn can reattach a live process that kept one. */
  earlierProfileIds?: string[]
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
          ...(typeof value.keyed === 'boolean' ? { keyed: value.keyed } : {}),
          ...(Array.isArray(value.earlierProfileIds)
            ? {
                earlierProfileIds: value.earlierProfileIds.filter(
                  (id): id is string => typeof id === 'string'
                )
              }
            : {})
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

/** Records that a launch of the chat got its bound profile's key, which its process keeps. Throws
 *  when that cannot be saved, so the launch withholds the key. */
export async function noteEndpointProfileSessionKeyed(sessionId: string): Promise<void> {
  const bindings = await loadedBindings()
  const existing = bindings[sessionId]
  if (!existing) {
    return
  }
  if (existing.keyed === true) {
    // A concurrent launch's mark may still be saving: its failure withholds this key too.
    await keyedBindingSaves.get(existing)
    return
  }
  await saveKeyedBinding(bindings, sessionId, { ...existing, keyed: true }, existing)
}

/** A terminal's binding key; daemon terminals keep their spawn env across app restarts. */
export function terminalEndpointProfileBindingKey(ptyId: string): string {
  return `terminal:${ptyId}`
}

// A keyed binding whose save is still pending, until that save settles.
const keyedBindingSaves = new WeakMap<EndpointProfileSessionBinding, Promise<unknown>>()
// A keyed binding whose save failed, to what its rollback restored: a later rollback skips it.
const failedKeyedBindings = new WeakMap<
  EndpointProfileSessionBinding,
  EndpointProfileSessionBinding | undefined
>()

/** Records the profile whose key a terminal's spawn env got. The spawn may only reattach a live
 *  process that kept an earlier key, so a terminal never forgets a key it was given: a launch with
 *  no key changes nothing, and a new key joins the earlier ones. */
export async function recordEndpointProfileTerminalLaunch(
  ptyId: string,
  profileId: string | null
): Promise<void> {
  const bindings = await loadedBindings()
  const key = terminalEndpointProfileBindingKey(ptyId)
  const existing = bindings[key]
  if (profileId === null) {
    return
  }
  if (existing?.profileId === profileId) {
    // A concurrent spawn's binding may still be saving: its failure withholds this key too.
    await keyedBindingSaves.get(existing)
    return
  }
  const earlier = [
    ...new Set([...(existing?.earlierProfileIds ?? []), existing?.profileId ?? profileId])
  ].filter((id) => id !== profileId)
  const binding: EndpointProfileSessionBinding = {
    profileId,
    unattended: false,
    keyed: true,
    ...(earlier.length > 0 ? { earlierProfileIds: earlier } : {})
  }
  await saveKeyedBinding(bindings, key, binding, existing)
}

/** Saves a binding that says its process holds a key. Thrown to the launch, which then withholds the
 *  key: a process that outlives a restart holds one only if its saved binding says so. A failed
 *  save restores what was there, so a later launch tries again. */
async function saveKeyedBinding(
  bindings: Bindings,
  key: string,
  binding: EndpointProfileSessionBinding,
  existing: EndpointProfileSessionBinding | undefined
): Promise<void> {
  bindings[key] = binding
  const write = writes.then(() => persist(bindings))
  writes = write.catch(() => undefined)
  keyedBindingSaves.set(binding, write)
  try {
    await write
  } catch (error) {
    let restored = existing
    while (restored && failedKeyedBindings.has(restored)) {
      restored = failedKeyedBindings.get(restored)
    }
    failedKeyedBindings.set(binding, restored)
    if (bindings[key] === binding) {
      if (restored) {
        bindings[key] = restored
      } else {
        delete bindings[key]
      }
    }
    throw error
  } finally {
    keyedBindingSaves.delete(binding)
  }
}

/** Test seam: forget the loaded bindings so the next call reads the file again. */
export function resetEndpointProfileSessionBindingsForTests(): void {
  loaded = undefined
}
