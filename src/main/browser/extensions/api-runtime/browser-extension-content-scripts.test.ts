import { runInThisContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type StoredScript = Record<string, unknown> & { id: string }

type MockChrome = {
  runtime: { lastError: { message: string } | null }
  scripting: {
    getRegisteredContentScripts: (callback: (scripts: StoredScript[]) => void) => void
    registerContentScripts: (scripts: StoredScript[], callback: (value?: unknown) => void) => void
  }
}

type TestHarness = {
  chrome: MockChrome | null
  storedScripts: Map<string, StoredScript[]>
}

const harness = vi.hoisted((): TestHarness => ({
  chrome: null,
  storedScripts: new Map()
}))

function storeKey(profileId: string, extensionId: string): string {
  return `${profileId}:${extensionId}`
}

async function evaluateNativeCode(code: string): Promise<unknown> {
  if (!harness.chrome) {
    throw new Error('Mock chrome scripting API was not configured')
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  Object.defineProperty(globalThis, 'chrome', {
    value: harness.chrome,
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

vi.mock('./browser-extension-contexts', () => ({
  getHostSessionState: () => null
}))

vi.mock('./browser-extension-native-page', () => ({
  runBrowserExtensionNativePage: ({ code }: { code: string }) => evaluateNativeCode(code)
}))

vi.mock('../profile-storage/browser-extension-profile-state-store', () => ({
  getBrowserExtensionProfileStateStore: () => ({
    read: (profileId: string, extensionId: string) => ({
      contentScripts: structuredClone(
        harness.storedScripts.get(storeKey(profileId, extensionId)) ?? []
      )
    }),
    update: (
      profileId: string,
      extensionId: string,
      change: (state: { contentScripts: StoredScript[] }) => { contentScripts: StoredScript[] }
    ) => {
      const key = storeKey(profileId, extensionId)
      const current = { contentScripts: structuredClone(harness.storedScripts.get(key) ?? []) }
      const next = change(current)
      harness.storedScripts.set(key, structuredClone(next.contentScripts))
      return next
    }
  })
}))

import {
  forgetBrowserExtensionContentScriptRestore,
  forgetBrowserExtensionSessionContentScripts,
  restoreBrowserExtensionContentScripts,
  runBrowserExtensionContentScriptMethod
} from './browser-extension-content-scripts'

const PROFILE_ID = 'default'
const EXTENSION_ID = 'a'.repeat(32)

function createSession(): Electron.Session {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: content script state uses session only as an opaque WeakMap key.
  return {} as unknown as Electron.Session
}

function createExtension(id = EXTENSION_ID): Electron.Extension {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: content script restore reads only extension.id.
  return { id } as unknown as Electron.Extension
}

function createMockChrome(options: {
  initial?: StoredScript[]
  onBeforeRegister?: (
    script: StoredScript,
    nativeScripts: Map<string, StoredScript>
  ) => string | undefined
}): { chrome: MockChrome; registerAttempts: string[] } {
  const nativeScripts = new Map<string, StoredScript>(
    (options.initial ?? []).map((script) => [script.id, structuredClone(script)])
  )
  const registerAttempts: string[] = []
  const runtime: { lastError: { message: string } | null } = { lastError: null }

  const finish = <T>(callback: (value: T) => void, value: T, errorMessage?: string): void => {
    runtime.lastError = errorMessage ? { message: errorMessage } : null
    try {
      callback(value)
    } finally {
      runtime.lastError = null
    }
  }

  const chrome: MockChrome = {
    runtime,
    scripting: {
      getRegisteredContentScripts: (callback) => {
        finish(callback, structuredClone([...nativeScripts.values()]))
      },
      registerContentScripts: (scripts, callback) => {
        for (const script of scripts) {
          registerAttempts.push(script.id)
          const injectedError = options.onBeforeRegister?.(script, nativeScripts)
          if (injectedError) {
            finish(callback, undefined, injectedError)
            return
          }
          if (nativeScripts.has(script.id)) {
            finish(callback, undefined, `Duplicate script ID '${script.id}'`)
            return
          }
          nativeScripts.set(script.id, structuredClone(script))
        }
        finish(callback, undefined)
      }
    }
  }

  return { chrome, registerAttempts }
}

describe('browser-extension-content-scripts restore', () => {
  let session: Electron.Session
  let extension: Electron.Extension

  beforeEach(() => {
    session = createSession()
    extension = createExtension()
    harness.chrome = null
    harness.storedScripts.clear()
  })

  afterEach(() => {
    forgetBrowserExtensionContentScriptRestore(session, extension.id)
    forgetBrowserExtensionSessionContentScripts(PROFILE_ID, extension.id)
    harness.chrome = null
    harness.storedScripts.clear()
  })

  it('skips already-registered scripts and reconciles stored state', async () => {
    const staleAutofill = { id: 'autofill', js: ['stale-v1.js'] }
    const liveAutofill = { id: 'autofill', js: ['live-v2.js'] }
    const notifications = { id: 'notifications', js: ['notify.js'] }
    const passkeys = { id: 'passkeys', js: ['passkeys.js'] }

    harness.storedScripts.set(storeKey(PROFILE_ID, extension.id), [staleAutofill, notifications])
    const mock = createMockChrome({ initial: [liveAutofill] })
    harness.chrome = mock.chrome

    await restoreBrowserExtensionContentScripts(session, PROFILE_ID, extension, 1_000)

    expect(mock.registerAttempts).toEqual(['notifications'])
    expect(harness.storedScripts.get(storeKey(PROFILE_ID, extension.id))).toEqual([
      liveAutofill,
      notifications
    ])

    await expect(
      runBrowserExtensionContentScriptMethod(
        session,
        PROFILE_ID,
        extension,
        'getRegisteredContentScripts',
        []
      )
    ).resolves.toEqual([liveAutofill, notifications])

    await runBrowserExtensionContentScriptMethod(
      session,
      PROFILE_ID,
      extension,
      'registerContentScripts',
      [[passkeys]]
    )

    expect(harness.storedScripts.get(storeKey(PROFILE_ID, extension.id))).toEqual([
      liveAutofill,
      notifications,
      passkeys
    ])
  })

  it('recovers from concurrent registration during restore', async () => {
    const storedAutofill = { id: 'autofill', js: ['stored-a.js'] }
    const concurrentAutofill = { id: 'autofill', js: ['concurrent-a.js'] }
    const notifications = { id: 'notifications', js: ['notify.js'] }

    harness.storedScripts.set(storeKey(PROFILE_ID, extension.id), [storedAutofill, notifications])
    let raced = false
    const mock = createMockChrome({
      onBeforeRegister: (script, nativeScripts) => {
        if (script.id === 'autofill' && !raced) {
          raced = true
          nativeScripts.set(concurrentAutofill.id, structuredClone(concurrentAutofill))
        }
        return undefined
      }
    })
    harness.chrome = mock.chrome

    await restoreBrowserExtensionContentScripts(session, PROFILE_ID, extension, 1_000)

    expect(harness.storedScripts.get(storeKey(PROFILE_ID, extension.id))).toEqual([
      concurrentAutofill,
      notifications
    ])
    await expect(
      runBrowserExtensionContentScriptMethod(
        session,
        PROFILE_ID,
        extension,
        'getRegisteredContentScripts',
        []
      )
    ).resolves.toEqual([concurrentAutofill, notifications])
  })

  it('fails closed on genuine restore errors after skipping existing IDs', async () => {
    const liveAutofill = { id: 'autofill', js: ['live-a.js'] }
    const storedAutofill = { id: 'autofill', js: ['stored-a.js'] }
    const brokenScript = { id: 'broken', js: ['broken.js'] }

    harness.storedScripts.set(storeKey(PROFILE_ID, extension.id), [storedAutofill, brokenScript])
    const mock = createMockChrome({
      initial: [liveAutofill],
      onBeforeRegister: (script) => (script.id === 'broken' ? 'Invalid match pattern' : undefined)
    })
    harness.chrome = mock.chrome

    await expect(
      restoreBrowserExtensionContentScripts(session, PROFILE_ID, extension, 1_000)
    ).rejects.toThrow('Invalid match pattern')

    await expect(
      runBrowserExtensionContentScriptMethod(
        session,
        PROFILE_ID,
        extension,
        'getRegisteredContentScripts',
        []
      )
    ).rejects.toThrow('Invalid match pattern')
  })

  it('skips duplicate script IDs within the restore list itself', async () => {
    const first = { id: 'shared', js: ['first.js'] }
    const duplicate = { id: 'shared', js: ['second.js'] }
    const other = { id: 'other', js: ['other.js'] }

    harness.storedScripts.set(storeKey(PROFILE_ID, extension.id), [first, duplicate, other])
    const mock = createMockChrome({})
    harness.chrome = mock.chrome

    await restoreBrowserExtensionContentScripts(session, PROFILE_ID, extension, 1_000)

    expect(mock.registerAttempts).toEqual(['shared', 'other'])
    expect(harness.storedScripts.get(storeKey(PROFILE_ID, extension.id))).toEqual([first, other])
    await expect(
      runBrowserExtensionContentScriptMethod(
        session,
        PROFILE_ID,
        extension,
        'getRegisteredContentScripts',
        []
      )
    ).resolves.toEqual([first, other])
  })
})
