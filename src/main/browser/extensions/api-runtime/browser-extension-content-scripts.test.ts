import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInThisContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type StoredScript = Record<string, unknown> & { id: string }
type ScriptFilter = { ids?: string[] }

type FakeNativeScripting = {
  chrome: {
    runtime: { lastError: { message: string } | null }
    scripting: {
      getRegisteredContentScripts: (
        filterOrCallback: ScriptFilter | ((scripts: StoredScript[]) => void),
        maybeCallback?: (scripts: StoredScript[]) => void
      ) => void
      registerContentScripts: (scripts: StoredScript[], callback: (value?: unknown) => void) => void
      unregisterContentScripts: (
        filterOrCallback: ScriptFilter | ((value?: unknown) => void),
        maybeCallback?: (value?: unknown) => void
      ) => void
    }
  }
  registerAttempts: string[]
  unregisterCalls: (ScriptFilter | null)[]
  scripts: Map<string, StoredScript>
  failNextNativePageWith: Error | null
  failRegisterForId: string | null
  simulateIdleUnload: () => void
}

const harness = vi.hoisted(() => ({
  userData: '',
  nativeBySession: new WeakMap<Electron.Session, FakeNativeScripting>()
}))

vi.mock('electron', () => ({
  app: { getPath: () => harness.userData }
}))

vi.mock('./browser-extension-contexts', () => ({
  getHostSessionState: () => null
}))

vi.mock('./browser-extension-native-page', () => ({
  runBrowserExtensionNativePage: async ({
    session,
    code
  }: {
    session: Electron.Session
    code: string
  }): Promise<unknown> => {
    const env = harness.nativeBySession.get(session)
    if (!env) {
      throw new Error('Fake native scripting environment not configured')
    }
    if (env.failNextNativePageWith) {
      const error = env.failNextNativePageWith
      env.failNextNativePageWith = null
      throw error
    }
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
    Object.defineProperty(globalThis, 'chrome', {
      value: env.chrome,
      configurable: true,
      writable: true
    })
    try {
      const result: unknown = await runInThisContext(code)
      return result
    } finally {
      if (previous) {
        Object.defineProperty(globalThis, 'chrome', previous)
      } else {
        Reflect.deleteProperty(globalThis, 'chrome')
      }
    }
  }
}))

import {
  forgetBrowserExtensionContentScriptRestore,
  forgetBrowserExtensionSessionContentScripts,
  restartBrowserExtensionContentScripts,
  restoreBrowserExtensionContentScripts,
  runBrowserExtensionContentScriptMethod
} from './browser-extension-content-scripts'
import { forgetBrowserExtensionCleanStartNeed } from '../profile-sessions/browser-extension-idle-kept-state'
import { BrowserExtensionProfileStateStore } from '../profile-storage/browser-extension-profile-state-store'

const PROFILE_ID = 'default'
const ROUTE_PROFILE_ID = `route-${'1'.repeat(64)}`
const EXTENSION_ID = 'nngceckbapebfimnlniiiahkandclblb'

function fakeSession(): Electron.Session {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: content script state uses session only as an opaque WeakMap key.
  return {} as unknown as Electron.Session
}

function fakeExtension(id = EXTENSION_ID): Electron.Extension {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: content script restore reads only extension.id.
  return { id } as unknown as Electron.Extension
}

function createFakeNativeScripting(initial: StoredScript[] = []): FakeNativeScripting {
  const scripts = new Map<string, StoredScript>(
    initial.map((script) => [script.id, structuredClone(script)])
  )
  const runtime: { lastError: { message: string } | null } = { lastError: null }
  const finish = <T>(callback: (value: T) => void, value: T, errorMessage?: string): void => {
    runtime.lastError = errorMessage ? { message: errorMessage } : null
    try {
      callback(value)
    } finally {
      runtime.lastError = null
    }
  }

  const env: FakeNativeScripting = {
    registerAttempts: [],
    unregisterCalls: [],
    scripts,
    failNextNativePageWith: null,
    failRegisterForId: null,
    simulateIdleUnload: () => {
      for (const [id, script] of scripts) {
        if (script.persistAcrossSessions === false) {
          scripts.delete(id)
        }
      }
    },
    chrome: {
      runtime,
      scripting: {
        getRegisteredContentScripts: (filterOrCallback, maybeCallback) => {
          const filter = typeof filterOrCallback === 'function' ? undefined : filterOrCallback
          const callback = typeof filterOrCallback === 'function' ? filterOrCallback : maybeCallback
          if (!callback) {
            throw new Error('Missing callback')
          }
          const matching = [...scripts.values()].filter(
            (script) => !filter?.ids || filter.ids.includes(script.id)
          )
          finish(callback, structuredClone(matching))
        },
        registerContentScripts: (incoming, callback) => {
          for (const script of incoming) {
            env.registerAttempts.push(script.id)
            if (env.failRegisterForId === script.id) {
              finish(callback, undefined, `Failed to register '${script.id}'`)
              return
            }
            if (scripts.has(script.id)) {
              finish(callback, undefined, `Duplicate script ID '${script.id}'`)
              return
            }
            scripts.set(script.id, {
              ...structuredClone(script),
              persistAcrossSessions: script.persistAcrossSessions !== false
            })
          }
          finish(callback, undefined)
        },
        unregisterContentScripts: (filterOrCallback, maybeCallback) => {
          const filter = typeof filterOrCallback === 'function' ? null : filterOrCallback
          const callback = typeof filterOrCallback === 'function' ? filterOrCallback : maybeCallback
          if (!callback) {
            throw new Error('Missing callback')
          }
          env.unregisterCalls.push(filter ? structuredClone(filter) : null)
          if (filter?.ids) {
            for (const id of filter.ids) {
              scripts.delete(id)
            }
          } else {
            scripts.clear()
          }
          finish(callback, undefined)
        }
      }
    }
  }
  return env
}

describe('browser-extension-content-scripts', () => {
  beforeEach(() => {
    harness.userData = mkdtempSync(join(tmpdir(), 'orca-ext-scripts-'))
  })

  afterEach(() => {
    forgetBrowserExtensionSessionContentScripts(PROFILE_ID, EXTENSION_ID)
    forgetBrowserExtensionSessionContentScripts(ROUTE_PROFILE_ID, EXTENSION_ID)
    forgetBrowserExtensionCleanStartNeed(PROFILE_ID, EXTENSION_ID)
    rmSync(harness.userData, { recursive: true, force: true })
  })

  it('does not re-register Chromium persistent scripts from legacy profile-state.json or poison chrome.scripting', async () => {
    const profileDir = join(harness.userData, 'browser-extensions')
    mkdirSync(profileDir, { recursive: true })
    const persistent = {
      id: 'fido2-page-script-registration',
      js: ['content/fido2.js'],
      matches: ['https://*/*'],
      persistAcrossSessions: true
    }
    writeFileSync(
      join(profileDir, 'profile-state.json'),
      JSON.stringify({
        [PROFILE_ID]: {
          [EXTENSION_ID]: {
            grantedPermissions: ['scripting'],
            contentScripts: [persistent]
          }
        }
      })
    )

    const sess = fakeSession()
    const ext = fakeExtension()
    const env = createFakeNativeScripting([persistent])
    harness.nativeBySession.set(sess, env)

    await restoreBrowserExtensionContentScripts(sess, PROFILE_ID, ext, 2_500)
    expect(env.registerAttempts).toEqual([])

    const listed = await runBrowserExtensionContentScriptMethod(
      sess,
      PROFILE_ID,
      ext,
      'getRegisteredContentScripts',
      [{ ids: ['fido2-page-script-registration'] }]
    )
    expect(listed).toEqual([persistent])

    await runBrowserExtensionContentScriptMethod(sess, PROFILE_ID, ext, 'registerContentScripts', [
      [{ id: 'ipc-content-script', js: ['content/ipc.js'], matches: ['https://*/*'] }]
    ])
    expect([...env.scripts.keys()]).toEqual([
      'fido2-page-script-registration',
      'ipc-content-script'
    ])
  })

  it('restores only persistAcrossSessions:false scripts on idle resume and isolates profiles', async () => {
    const localSession = fakeSession()
    const routeSession = fakeSession()
    const ext = fakeExtension()
    const localEnv = createFakeNativeScripting()
    const routeEnv = createFakeNativeScripting()
    harness.nativeBySession.set(localSession, localEnv)
    harness.nativeBySession.set(routeSession, routeEnv)

    await runBrowserExtensionContentScriptMethod(
      localSession,
      PROFILE_ID,
      ext,
      'registerContentScripts',
      [
        [
          {
            id: 'persistent-1',
            js: ['p.js'],
            matches: ['https://*/*'],
            persistAcrossSessions: true
          },
          { id: 'session-1', js: ['s.js'], matches: ['https://*/*'], persistAcrossSessions: false }
        ]
      ]
    )
    await runBrowserExtensionContentScriptMethod(
      routeSession,
      ROUTE_PROFILE_ID,
      ext,
      'registerContentScripts',
      [
        [
          {
            id: 'route-session',
            js: ['r.js'],
            matches: ['https://*/*'],
            persistAcrossSessions: false
          }
        ]
      ]
    )

    // Idle unload drops session-only scripts natively; Orca clears only restore state, not sessionScripts.
    forgetBrowserExtensionContentScriptRestore(localSession, ext.id)
    forgetBrowserExtensionContentScriptRestore(routeSession, ext.id)
    localEnv.simulateIdleUnload()
    routeEnv.simulateIdleUnload()
    localEnv.registerAttempts.length = 0
    routeEnv.registerAttempts.length = 0

    await restoreBrowserExtensionContentScripts(localSession, PROFILE_ID, ext, 2_500)
    await restoreBrowserExtensionContentScripts(routeSession, ROUTE_PROFILE_ID, ext, 2_500)

    expect(localEnv.registerAttempts).toEqual(['session-1'])
    expect([...localEnv.scripts.keys()]).toEqual(['persistent-1', 'session-1'])
    expect(routeEnv.registerAttempts).toEqual(['route-session'])
    expect([...routeEnv.scripts.keys()]).toEqual(['route-session'])
  })

  it('unregisters only half-restored session scripts on failed idle-resume restart while preserving persistent scripts', async () => {
    const sess = fakeSession()
    const ext = fakeExtension()
    const env = createFakeNativeScripting()
    harness.nativeBySession.set(sess, env)

    await runBrowserExtensionContentScriptMethod(sess, PROFILE_ID, ext, 'registerContentScripts', [
      [
        { id: 'persistent-1', js: ['p.js'], matches: ['https://*/*'], persistAcrossSessions: true },
        { id: 'session-1', js: ['s1.js'], matches: ['https://*/*'], persistAcrossSessions: false },
        { id: 'session-2', js: ['s2.js'], matches: ['https://*/*'], persistAcrossSessions: false }
      ]
    ])

    forgetBrowserExtensionContentScriptRestore(sess, ext.id)
    env.simulateIdleUnload()
    env.failRegisterForId = 'session-2'

    await expect(
      restoreBrowserExtensionContentScripts(sess, PROFILE_ID, ext, 2_500)
    ).rejects.toThrow("Failed to register 'session-2'")
    // session-1 was registered before session-2 failed, and state.failed holds off concurrent calls.
    expect([...env.scripts.keys()]).toEqual(['persistent-1', 'session-1'])
    await expect(
      runBrowserExtensionContentScriptMethod(
        sess,
        PROFILE_ID,
        ext,
        'getRegisteredContentScripts',
        []
      )
    ).rejects.toThrow("Failed to register 'session-2'")

    env.failRegisterForId = null
    // If cleanup itself times out, the next scripting call retries session cleanup instead of staying poisoned.
    env.failNextNativePageWith = new Error('Native extension operation timed out')
    await expect(
      restartBrowserExtensionContentScripts(sess, PROFILE_ID, ext, 2_500)
    ).rejects.toThrow('Native extension operation timed out')

    const listed = await runBrowserExtensionContentScriptMethod(
      sess,
      PROFILE_ID,
      ext,
      'getRegisteredContentScripts',
      []
    )
    expect(env.unregisterCalls).toEqual([{ ids: ['session-1'] }])
    expect([...env.scripts.keys()]).toEqual(['persistent-1'])
    expect(listed).toEqual([env.scripts.get('persistent-1')])
  })

  it('does not poison future chrome.scripting calls after a transient failure when nothing is being restored', async () => {
    const sess = fakeSession()
    const ext = fakeExtension()
    const persistent = {
      id: 'persistent-1',
      js: ['p.js'],
      matches: ['https://*/*'],
      persistAcrossSessions: true
    }
    const env = createFakeNativeScripting([persistent])
    harness.nativeBySession.set(sess, env)

    env.failNextNativePageWith = new Error('Native extension operation timed out')
    await expect(
      runBrowserExtensionContentScriptMethod(
        sess,
        PROFILE_ID,
        ext,
        'getRegisteredContentScripts',
        []
      )
    ).rejects.toThrow('Native extension operation timed out')

    // Subsequent call succeeds instead of rethrowing the stale timeout error forever.
    const listed = await runBrowserExtensionContentScriptMethod(
      sess,
      PROFILE_ID,
      ext,
      'getRegisteredContentScripts',
      []
    )
    expect(listed).toEqual([persistent])

    // Same for a transient failure on a mutating call once restored.
    env.failNextNativePageWith = new Error('Native extension operation timed out')
    await expect(
      runBrowserExtensionContentScriptMethod(sess, PROFILE_ID, ext, 'registerContentScripts', [
        [{ id: 'ipc-content-script', js: ['ipc.js'], matches: ['https://*/*'] }]
      ])
    ).rejects.toThrow('Native extension operation timed out')

    await runBrowserExtensionContentScriptMethod(sess, PROFILE_ID, ext, 'registerContentScripts', [
      [{ id: 'ipc-content-script', js: ['ipc.js'], matches: ['https://*/*'] }]
    ])
    expect([...env.scripts.keys()]).toEqual(['persistent-1', 'ipc-content-script'])
  })

  it('keeps restored session scripts synchronized after a method-first rejection and strips legacy contentScripts on save', async () => {
    const sess = fakeSession()
    const ext = fakeExtension()
    const env = createFakeNativeScripting()
    harness.nativeBySession.set(sess, env)

    await runBrowserExtensionContentScriptMethod(sess, PROFILE_ID, ext, 'registerContentScripts', [
      [{ id: 'session-1', js: ['s1.js'], matches: ['https://*/*'], persistAcrossSessions: false }]
    ])
    forgetBrowserExtensionContentScriptRestore(sess, ext.id)
    env.simulateIdleUnload()
    // Simulate another session script already present natively before the rejecting call runs.
    env.scripts.set('session-native', {
      id: 'session-native',
      js: ['native.js'],
      matches: ['https://*/*'],
      persistAcrossSessions: false
    })

    // Method arrives before restoreBrowserExtensionContentScripts and fails with duplicate ID.
    await expect(
      runBrowserExtensionContentScriptMethod(sess, PROFILE_ID, ext, 'registerContentScripts', [
        [{ id: 'session-1', js: ['s1.js'], matches: ['https://*/*'], persistAcrossSessions: false }]
      ])
    ).rejects.toThrow("Duplicate script ID 'session-1'")

    // Restore completed, sessionScripts refreshed from Chromium despite the rejection, and a second idle resume restores both.
    await restoreBrowserExtensionContentScripts(sess, PROFILE_ID, ext, 2_500)
    forgetBrowserExtensionContentScriptRestore(sess, ext.id)
    env.simulateIdleUnload()
    await restoreBrowserExtensionContentScripts(sess, PROFILE_ID, ext, 2_500)
    expect([...env.scripts.keys()]).toEqual(['session-native', 'session-1'])

    // Legacy profile-state.json parses cleanly, keeps sibling fields, and drops contentScripts on write.
    const storeDir = join(harness.userData, 'store-compat')
    mkdirSync(storeDir, { recursive: true })
    const statePath = join(storeDir, 'profile-state.json')
    writeFileSync(
      statePath,
      JSON.stringify({
        [PROFILE_ID]: {
          [EXTENSION_ID]: {
            grantedPermissions: ['scripting'],
            contentScripts: [{ id: 'legacy-script' }]
          }
        }
      })
    )
    const store = new BrowserExtensionProfileStateStore(storeDir)
    try {
      expect(store.read(PROFILE_ID, EXTENSION_ID).grantedPermissions).toEqual(['scripting'])
      store.update(PROFILE_ID, EXTENSION_ID, (prev) => ({
        ...prev,
        grantedOrigins: ['https://example.com/*']
      }))
      await store.flush()
      const saved: Record<string, Record<string, Record<string, unknown>>> = JSON.parse(
        readFileSync(statePath, 'utf8')
      )
      expect(saved[PROFILE_ID]?.[EXTENSION_ID]?.grantedPermissions).toEqual(['scripting'])
      expect(saved[PROFILE_ID]?.[EXTENSION_ID]?.grantedOrigins).toEqual(['https://example.com/*'])
      expect('contentScripts' in (saved[PROFILE_ID]?.[EXTENSION_ID] ?? {})).toBe(false)
    } finally {
      await store.close()
    }
  })
})
