import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { noteBrowserExtensionNeedsCleanStart } from '../profile-sessions/browser-extension-idle-kept-state'
import { getBrowserExtensionContextSignal } from './browser-extension-context-lifetime'
import { getHostSessionState } from './browser-extension-contexts'
import { runBrowserExtensionNativePage } from './browser-extension-native-page'

export type ContentScriptMethod =
  | 'registerContentScripts'
  | 'updateContentScripts'
  | 'unregisterContentScripts'
  | 'getRegisteredContentScripts'

type NativeContentScriptMethods = Partial<Record<ContentScriptMethod, unknown>>

type ScriptState = {
  queue: Promise<unknown>
  controller: AbortController
  signal: AbortSignal
  restored: boolean
  needsSessionCleanup: boolean
  failed: Error | null
}
const states = new WeakMap<Electron.Session, Map<string, ScriptState>>()
/** Profile → extension → scripts registered with persistAcrossSessions false; kept across idle unloads. */
const sessionScripts = new Map<string, Map<string, Record<string, unknown>[]>>()
const scriptSchema = lazyZodSchema(() => z.object({ id: z.string() }).loose())
const replySchema = lazyZodSchema(() =>
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), scripts: z.array(scriptSchema), value: z.unknown() }),
    z.object({ ok: z.literal(false), scripts: z.array(scriptSchema), error: z.string() })
  ])
)

// Serialized into a native-only extension page; keep all its dependencies inside this function.
async function runNativeScripts(
  method: ContentScriptMethod | null,
  args: unknown[],
  restore: Record<string, unknown>[],
  clearSession: boolean
): Promise<unknown> {
  const root: { chrome?: unknown } = globalThis
  const chromeApi = root.chrome
  if (!chromeApi || typeof chromeApi !== 'object' || !('scripting' in chromeApi)) {
    throw new Error('Native scripting API is unavailable')
  }
  const scripting = chromeApi.scripting
  if (!scripting || typeof scripting !== 'object') {
    throw new Error('Native scripting API is unavailable')
  }
  const methods: NativeContentScriptMethods = scripting
  const call = (name: ContentScriptMethod, input: unknown[]): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const fn = methods[name]
      if (typeof fn !== 'function') {
        reject(new Error('Native scripting method is unavailable'))
        return
      }
      fn.call(scripting, ...input, (value: unknown) => {
        const runtime = 'runtime' in chromeApi ? chromeApi.runtime : null
        const error =
          runtime && typeof runtime === 'object' && 'lastError' in runtime
            ? runtime.lastError
            : null
        if (error && typeof error === 'object' && 'message' in error) {
          reject(new Error(String(error.message)))
        } else {
          resolve(value)
        }
      })
    })
  let registeredBeforeMethod: unknown[] | null = null
  if (clearSession) {
    const registered = await call('getRegisteredContentScripts', [])
    if (!Array.isArray(registered)) {
      throw new Error('Native scripting API returned invalid registered scripts')
    }
    const ids: string[] = []
    for (const item of registered) {
      const script: unknown = item
      if (
        script &&
        typeof script === 'object' &&
        'id' in script &&
        typeof script.id === 'string' &&
        script.id.length > 0 &&
        'persistAcrossSessions' in script &&
        script.persistAcrossSessions === false
      ) {
        ids.push(script.id)
      }
    }
    if (ids.length > 0) {
      await call('unregisterContentScripts', [{ ids }])
    } else {
      registeredBeforeMethod = registered
    }
  } else {
    // A failed restore retires this owner; partially restored registrations are never called ready.
    for (const script of restore) {
      await call('registerContentScripts', [[script]])
    }
  }
  let value: unknown
  let methodError: string | null = null
  try {
    value = method ? await call(method, args) : undefined
  } catch (error) {
    methodError = error instanceof Error ? error.message : String(error)
  }
  const scripts =
    method === null && registeredBeforeMethod !== null
      ? registeredBeforeMethod
      : methodError === null && method === 'getRegisteredContentScripts' && args.length === 0
        ? value
        : await call('getRegisteredContentScripts', [])
  return methodError === null
    ? { ok: true, scripts, value }
    : { ok: false, scripts, error: methodError }
}

function stateFor(session: Electron.Session, extensionId: string): ScriptState {
  let byId = states.get(session)
  if (!byId) {
    byId = new Map()
    states.set(session, byId)
  }
  let state = byId.get(extensionId)
  if (!state) {
    const controller = new AbortController()
    const host = getHostSessionState(session)
    state = {
      queue: Promise.resolve(),
      controller,
      signal: host
        ? AbortSignal.any([controller.signal, getBrowserExtensionContextSignal(host, extensionId)])
        : controller.signal,
      restored: false,
      needsSessionCleanup: false,
      failed: null
    }
    byId.set(extensionId, state)
  }
  return state
}

export function forgetBrowserExtensionSessionContentScripts(
  profileId: string,
  extensionId: string
): void {
  keepSessionContentScripts(profileId, extensionId, [])
}

function keepSessionContentScripts(
  profileId: string,
  extensionId: string,
  scripts: Record<string, unknown>[]
): void {
  const byExtension = sessionScripts.get(profileId) ?? new Map<string, Record<string, unknown>[]>()
  if (scripts.length > 0) {
    byExtension.set(extensionId, scripts)
  } else {
    byExtension.delete(extensionId)
  }
  if (byExtension.size > 0) {
    sessionScripts.set(profileId, byExtension)
  } else {
    sessionScripts.delete(profileId)
  }
}

export function forgetBrowserExtensionContentScriptRestore(
  session: Electron.Session,
  extensionId: string
): void {
  states.get(session)?.get(extensionId)?.controller.abort()
  states.get(session)?.delete(extensionId)
}

function enqueue(
  session: Electron.Session,
  profileId: string,
  extension: Electron.Extension,
  method: ContentScriptMethod | null,
  args: unknown[],
  timeoutMs: number
): Promise<unknown> {
  const state = stateFor(session, extension.id)
  const run = state.queue.then(async () => {
    state.signal.throwIfAborted()
    if (state.failed) {
      throw state.failed
    }
    const clearSession = state.needsSessionCleanup
    // Chromium persists persistAcrossSessions scripts on disk; Orca restores only idle-dropped session scripts.
    const restore =
      clearSession || state.restored ? [] : (sessionScripts.get(profileId)?.get(extension.id) ?? [])
    if (!clearSession && restore.length === 0) {
      state.restored = true
      if (!method) {
        return
      }
    }
    let reply: z.infer<typeof replySchema>
    try {
      const raw = await runBrowserExtensionNativePage({
        session,
        extensionId: extension.id,
        code: `(${runNativeScripts.toString()})(${JSON.stringify(method)},${JSON.stringify(args)},${JSON.stringify(restore)},${JSON.stringify(clearSession)})`,
        timeoutMs,
        signal: state.signal
      })
      state.signal.throwIfAborted()
      reply = replySchema.parse(raw)
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      if (restore.length > 0) {
        // A failed restore may leave half-registered session scripts; retire this owner until restart/unload.
        state.failed = failure
      } else if (
        !state.signal.aborted &&
        method !== null &&
        method !== 'getRegisteredContentScripts'
      ) {
        // A timed-out mutation may have landed in Chromium without updating sessionScripts.
        noteBrowserExtensionNeedsCleanStart(profileId, extension.id)
      }
      throw failure
    }
    state.needsSessionCleanup = false
    state.restored = true
    keepSessionContentScripts(
      profileId,
      extension.id,
      reply.scripts.filter((script) => script.persistAcrossSessions === false)
    )
    if (!reply.ok) {
      throw new Error(reply.error)
    }
    return reply.value
  })
  state.queue = run.catch(() => undefined)
  return run
}

/**
 * A resumed extension whose restore failed partway starts clean: half-restored session scripts
 * are unregistered, Chromium's persistent scripts stay intact, and scripting calls work again.
 * If cleanup itself fails, the flag stays armed so the next scripting call retries it first.
 */
export async function restartBrowserExtensionContentScripts(
  session: Electron.Session,
  profileId: string,
  extension: Electron.Extension,
  timeoutMs: number
): Promise<void> {
  forgetBrowserExtensionContentScriptRestore(session, extension.id)
  forgetBrowserExtensionSessionContentScripts(profileId, extension.id)
  const state = stateFor(session, extension.id)
  state.needsSessionCleanup = true
  await enqueue(session, profileId, extension, null, [], timeoutMs)
}

export async function restoreBrowserExtensionContentScripts(
  session: Electron.Session,
  profileId: string,
  extension: Electron.Extension,
  timeoutMs: number
): Promise<void> {
  await enqueue(session, profileId, extension, null, [], timeoutMs)
}

export function runBrowserExtensionContentScriptMethod(
  session: Electron.Session,
  profileId: string,
  extension: Electron.Extension,
  method: ContentScriptMethod,
  args: unknown[]
): Promise<unknown> {
  return enqueue(session, profileId, extension, method, args, 5_000)
}
