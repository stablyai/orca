import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInThisContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type StoredScript = Record<string, unknown> & { id: string }
type ScriptFilter = { ids?: string[] }

type MockChrome = {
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

type TestHarness = {
  userData: string
  chromeBySession: WeakMap<Electron.Session, MockChrome>
}

const harness = vi.hoisted((): TestHarness => ({
  userData: '',
  chromeBySession: new WeakMap()
}))

async function evaluateNativeCode(session: Electron.Session, code: string): Promise<unknown> {
  const chrome = harness.chromeBySession.get(session)
  if (!chrome) {
    throw new Error('Mock chrome scripting API was not configured')
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  Object.defineProperty(globalThis, 'chrome', {
    value: chrome,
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

vi.mock('electron', () => ({
  app: { getPath: () => harness.userData }
}))

vi.mock('./browser-extension-contexts', () => ({
  getHostSessionState: () => null
}))

vi.mock('./browser-extension-native-page', () => ({
  runBrowserExtensionNativePage: ({ session, code }: { session: Electron.Session; code: string }) =>
    evaluateNativeCode(session, code)
}))

import {
  forgetBrowserExtensionContentScriptRestore,
  forgetBrowserExtensionSessionContentScripts,
  restartBrowserExtensionContentScripts,
  restoreBrowserExtensionContentScripts,
  runBrowserExtensionContentScriptMethod
} from './browser-extension-content-scripts'
import { BrowserExtensionProfileStateStore } from '../profile-storage/browser-extension-profile-state-store'

const PROFILE_ID = 'default'
const SSH_ROUTE_PROFILE_ID = `route-${'1'.repeat(64)}`
const THIS_DEVICE_ROUTE_PROFILE_ID = `route-${'2'.repeat(64)}`
const EXTENSION_ID = 'a'.repeat(32)

function createSession(): Electron.Session {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: content script state uses session only as an opaque WeakMap key.
  return {} as unknown as Electron.Session
}

function createExtension(id = EXTENSION_ID): Electron.Extension {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: content script restore reads only extension.id.
  return { id } as unknown as Electron.Extension
}

type MockChromeController = {
  chrome: MockChrome
  registerAttempts: string[]
  registeredInputs: StoredScript[]
  unregisterCalls: (ScriptFilter | null)[]
  finishPendingLoad: () => void
  simulateIdleUnloadAndReload: (options?: { deferPersistentLoad?: boolean }) => void
  setOnBeforeRegister: (
    handler:
      | ((script: StoredScript, nativeScripts: Map<string, StoredScript>) => string | undefined)
      | undefined
  ) => void
  setNormalizeOnRegister: (handler: ((script: StoredScript) => StoredScript) | undefined) => void
}

function createMockChrome(options: {
  initial?: StoredScript[]
  pendingPersistent?: StoredScript[]
  onBeforeRegister?: (
    script: StoredScript,
    nativeScripts: Map<string, StoredScript>
  ) => string | undefined
  normalizeOnRegister?: (script: StoredScript) => StoredScript
}): MockChromeController {
  const nativeScripts = new Map<string, StoredScript>(
    (options.initial ?? []).map((script) => [script.id, structuredClone(script)])
  )
  const pendingPersistent = new Map<string, StoredScript>(
    (options.pendingPersistent ?? []).map((script) => [script.id, structuredClone(script)])
  )
  const registerAttempts: string[] = []
  const registeredInputs: StoredScript[] = []
  const unregisterCalls: (ScriptFilter | null)[] = []
  const runtime: { lastError: { message: string } | null } = { lastError: null }
  let onBeforeRegister = options.onBeforeRegister
  let normalizeOnRegister = options.normalizeOnRegister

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
      getRegisteredContentScripts: (filterOrCallback, maybeCallback) => {
        const filter = typeof filterOrCallback === 'function' ? undefined : filterOrCallback
        const callback = typeof filterOrCallback === 'function' ? filterOrCallback : maybeCallback
        if (!callback) {
          throw new Error('Missing callback')
        }
        const entries = [...nativeScripts.values()].filter(
          (script) => !filter?.ids || filter.ids.includes(script.id)
        )
        finish(callback, structuredClone(entries))
      },
      registerContentScripts: (scripts, callback) => {
        for (const script of scripts) {
          registerAttempts.push(script.id)
          registeredInputs.push(structuredClone(script))
          const injectedError = onBeforeRegister?.(script, nativeScripts)
          if (injectedError) {
            finish(callback, undefined, injectedError)
            return
          }
          if (pendingPersistent.has(script.id) || nativeScripts.has(script.id)) {
            finish(callback, undefined, `Duplicate script ID '${script.id}'`)
            return
          }
          const normalized: StoredScript = {
            ...structuredClone(script),
            persistAcrossSessions: script.persistAcrossSessions !== false
          }
          const stored = normalizeOnRegister ? normalizeOnRegister(normalized) : normalized
          nativeScripts.set(stored.id, stored)
        }
        finish(callback, undefined)
      },
      unregisterContentScripts: (filterOrCallback, maybeCallback) => {
        const filter = typeof filterOrCallback === 'function' ? null : filterOrCallback
        const callback = typeof filterOrCallback === 'function' ? filterOrCallback : maybeCallback
        if (!callback) {
          throw new Error('Missing callback')
        }
        unregisterCalls.push(filter ? structuredClone(filter) : null)
        if (filter?.ids) {
          for (const id of filter.ids) {
            nativeScripts.delete(id)
            pendingPersistent.delete(id)
          }
        } else {
          nativeScripts.clear()
          pendingPersistent.clear()
        }
        finish(callback, undefined)
      }
    }
  }

  const finishPendingLoad = (): void => {
    for (const [id, script] of pendingPersistent) {
      nativeScripts.set(id, structuredClone(script))
    }
    pendingPersistent.clear()
  }

  const simulateIdleUnloadAndReload = (reloadOptions?: { deferPersistentLoad?: boolean }): void => {
    finishPendingLoad()
    for (const [id, script] of nativeScripts) {
      if (script.persistAcrossSessions === false) {
        nativeScripts.delete(id)
      } else if (reloadOptions?.deferPersistentLoad) {
        nativeScripts.delete(id)
        pendingPersistent.set(id, script)
      }
    }
  }

  return {
    chrome,
    registerAttempts,
    registeredInputs,
    unregisterCalls,
    finishPendingLoad,
    simulateIdleUnloadAndReload,
    setOnBeforeRegister: (handler) => {
      onBeforeRegister = handler
    },
    setNormalizeOnRegister: (handler) => {
      normalizeOnRegister = handler
    }
  }
}

function getObjectProperty(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  return Object.entries(value).find(([entryKey]) => entryKey === key)?.[1]
}

function readSavedExtensionEntry(
  path: string,
  profileId: string,
  extensionId: string
): Record<string, unknown> {
  const saved: unknown = JSON.parse(readFileSync(path, 'utf8'))
  const entry = getObjectProperty(getObjectProperty(saved, profileId), extensionId)
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`Missing saved state for ${profileId}/${extensionId}`)
  }
  return Object.fromEntries(Object.entries(entry))
}

describe('browser-extension-content-scripts single ownership', () => {
  let session: Electron.Session
  let extension: Electron.Extension
  const tempDirs: string[] = []
  const trackedSessions: Electron.Session[] = []
  const trackedProfiles: string[] = []

  function registerSession(sess: Electron.Session, profileId: string, mock: MockChromeController) {
    harness.chromeBySession.set(sess, mock.chrome)
    trackedSessions.push(sess)
    trackedProfiles.push(profileId)
  }

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  beforeEach(() => {
    session = createSession()
    extension = createExtension()
    harness.userData = ''
  })

  afterEach(() => {
    for (const sess of trackedSessions.splice(0)) {
      forgetBrowserExtensionContentScriptRestore(sess, extension.id)
      harness.chromeBySession.delete(sess)
    }
    forgetBrowserExtensionContentScriptRestore(session, extension.id)
    for (const profileId of new Set([PROFILE_ID, ...trackedProfiles.splice(0)])) {
      forgetBrowserExtensionSessionContentScripts(profileId, extension.id)
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('skips native restore on app restart with legacy store and pending load', async () => {
    const userDataDir = makeTempDir('orca-content-scripts-restart-')
    const storeDir = join(userDataDir, 'browser-extensions')
    mkdirSync(storeDir, { recursive: true })
    writeFileSync(
      join(storeDir, 'profile-state.json'),
      JSON.stringify({
        [PROFILE_ID]: {
          [extension.id]: {
            grantedPermissions: ['tabs'],
            contentScripts: [{ id: 'autofill', js: ['stale.js'] }]
          }
        }
      })
    )
    harness.userData = userDataDir

    const liveAutofill = { id: 'autofill', js: ['live.js'], persistAcrossSessions: true }
    const passkeys = { id: 'passkeys', js: ['passkeys.js'] }
    const mock = createMockChrome({ pendingPersistent: [liveAutofill] })
    registerSession(session, PROFILE_ID, mock)

    await restoreBrowserExtensionContentScripts(session, PROFILE_ID, extension, 1_000)

    expect(mock.registerAttempts).toEqual([])

    mock.finishPendingLoad()
    await expect(
      runBrowserExtensionContentScriptMethod(
        session,
        PROFILE_ID,
        extension,
        'getRegisteredContentScripts',
        []
      )
    ).resolves.toEqual([liveAutofill])

    await runBrowserExtensionContentScriptMethod(
      session,
      PROFILE_ID,
      extension,
      'registerContentScripts',
      [[passkeys]]
    )

    // Simulate a second app restart: fresh session and empty in-memory session scripts.
    forgetBrowserExtensionContentScriptRestore(session, extension.id)
    forgetBrowserExtensionSessionContentScripts(PROFILE_ID, extension.id)
    const restartedSession = createSession()
    mock.simulateIdleUnloadAndReload({ deferPersistentLoad: true })
    mock.registerAttempts.length = 0
    registerSession(restartedSession, PROFILE_ID, mock)

    await restoreBrowserExtensionContentScripts(restartedSession, PROFILE_ID, extension, 1_000)
    expect(mock.registerAttempts).toEqual([])

    mock.finishPendingLoad()
    await expect(
      runBrowserExtensionContentScriptMethod(
        restartedSession,
        PROFILE_ID,
        extension,
        'getRegisteredContentScripts',
        []
      )
    ).resolves.toEqual([
      liveAutofill,
      { id: 'passkeys', js: ['passkeys.js'], persistAcrossSessions: true }
    ])
  })

  it('restores only session scripts on idle resume and skips persistent scripts', async () => {
    const mock = createMockChrome({})
    registerSession(session, PROFILE_ID, mock)

    await runBrowserExtensionContentScriptMethod(
      session,
      PROFILE_ID,
      extension,
      'registerContentScripts',
      [
        [
          { id: 'autofill', js: ['autofill.js'] },
          { id: 'passkeys', js: ['passkeys.js'], persistAcrossSessions: true },
          { id: 'ephemeral', js: ['ephemeral.js'], persistAcrossSessions: false }
        ]
      ]
    )

    // Idle unload clears restore state while keeping sessionScripts; Chromium drops session scripts.
    forgetBrowserExtensionContentScriptRestore(session, extension.id)
    mock.simulateIdleUnloadAndReload({ deferPersistentLoad: true })
    mock.registerAttempts.length = 0

    await restoreBrowserExtensionContentScripts(session, PROFILE_ID, extension, 1_000)

    expect(mock.registerAttempts).toEqual(['ephemeral'])

    mock.finishPendingLoad()
    await expect(
      runBrowserExtensionContentScriptMethod(
        session,
        PROFILE_ID,
        extension,
        'getRegisteredContentScripts',
        []
      )
    ).resolves.toEqual([
      { id: 'ephemeral', js: ['ephemeral.js'], persistAcrossSessions: false },
      { id: 'autofill', js: ['autofill.js'], persistAcrossSessions: true },
      { id: 'passkeys', js: ['passkeys.js'], persistAcrossSessions: true }
    ])

    // Unregistering the session script clears the mirror so the next idle resume skips native restore.
    await runBrowserExtensionContentScriptMethod(
      session,
      PROFILE_ID,
      extension,
      'unregisterContentScripts',
      [{ ids: ['ephemeral'] }]
    )
    forgetBrowserExtensionContentScriptRestore(session, extension.id)
    mock.simulateIdleUnloadAndReload({ deferPersistentLoad: true })
    mock.registerAttempts.length = 0

    await restoreBrowserExtensionContentScripts(session, PROFILE_ID, extension, 1_000)
    expect(mock.registerAttempts).toEqual([])

    mock.finishPendingLoad()
    await expect(
      runBrowserExtensionContentScriptMethod(
        session,
        PROFILE_ID,
        extension,
        'getRegisteredContentScripts',
        []
      )
    ).resolves.toEqual([
      { id: 'autofill', js: ['autofill.js'], persistAcrossSessions: true },
      { id: 'passkeys', js: ['passkeys.js'], persistAcrossSessions: true }
    ])
  })

  it('clean-starts a failed idle resume by removing only session scripts', async () => {
    const mock = createMockChrome({})
    registerSession(session, PROFILE_ID, mock)

    await runBrowserExtensionContentScriptMethod(
      session,
      PROFILE_ID,
      extension,
      'registerContentScripts',
      [
        [
          { id: 'autofill', js: ['autofill.js'], persistAcrossSessions: true },
          { id: 'ephemeral-a', js: ['a.js'], persistAcrossSessions: false },
          { id: 'ephemeral-b', js: ['b.js'], persistAcrossSessions: false }
        ]
      ]
    )

    forgetBrowserExtensionContentScriptRestore(session, extension.id)
    mock.simulateIdleUnloadAndReload({ deferPersistentLoad: true })
    mock.setOnBeforeRegister((script) =>
      script.id === 'ephemeral-b' ? 'Invalid match pattern' : undefined
    )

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

    mock.setOnBeforeRegister(undefined)
    await restartBrowserExtensionContentScripts(session, PROFILE_ID, extension, 1_000)

    expect(mock.unregisterCalls).toEqual([{ ids: ['ephemeral-a'] }])
    mock.finishPendingLoad()
    await expect(
      runBrowserExtensionContentScriptMethod(
        session,
        PROFILE_ID,
        extension,
        'getRegisteredContentScripts',
        []
      )
    ).resolves.toEqual([{ id: 'autofill', js: ['autofill.js'], persistAcrossSessions: true }])

    // Clean start with no session scripts never calls unfiltered unregisterContentScripts.
    mock.unregisterCalls.length = 0
    await restartBrowserExtensionContentScripts(session, PROFILE_ID, extension, 1_000)
    expect(mock.unregisterCalls).toEqual([])
    await expect(
      runBrowserExtensionContentScriptMethod(
        session,
        PROFILE_ID,
        extension,
        'getRegisteredContentScripts',
        []
      )
    ).resolves.toEqual([{ id: 'autofill', js: ['autofill.js'], persistAcrossSessions: true }])
  })

  it('isolates session scripts across local, SSH, and This-device routed profiles', async () => {
    const sshSession = createSession()
    const thisDeviceSession = createSession()
    const localMock = createMockChrome({})
    const sshMock = createMockChrome({})
    const thisDeviceMock = createMockChrome({})
    registerSession(session, PROFILE_ID, localMock)
    registerSession(sshSession, SSH_ROUTE_PROFILE_ID, sshMock)
    registerSession(thisDeviceSession, THIS_DEVICE_ROUTE_PROFILE_ID, thisDeviceMock)

    await Promise.all([
      runBrowserExtensionContentScriptMethod(
        session,
        PROFILE_ID,
        extension,
        'registerContentScripts',
        [
          [
            { id: 'local-persist', js: ['lp.js'], persistAcrossSessions: true },
            { id: 'local-session', js: ['ls.js'], persistAcrossSessions: false }
          ]
        ]
      ),
      runBrowserExtensionContentScriptMethod(
        sshSession,
        SSH_ROUTE_PROFILE_ID,
        extension,
        'registerContentScripts',
        [
          [
            { id: 'ssh-persist', js: ['sp.js'], persistAcrossSessions: true },
            { id: 'ssh-session', js: ['ss.js'], persistAcrossSessions: false }
          ]
        ]
      ),
      runBrowserExtensionContentScriptMethod(
        thisDeviceSession,
        THIS_DEVICE_ROUTE_PROFILE_ID,
        extension,
        'registerContentScripts',
        [
          [
            { id: 'device-persist', js: ['dp.js'], persistAcrossSessions: true },
            { id: 'device-session', js: ['ds.js'], persistAcrossSessions: false }
          ]
        ]
      )
    ])

    localMock.registerAttempts.length = 0
    sshMock.registerAttempts.length = 0
    thisDeviceMock.registerAttempts.length = 0

    // Idle unload and resume only the SSH routed profile.
    forgetBrowserExtensionContentScriptRestore(sshSession, extension.id)
    sshMock.simulateIdleUnloadAndReload({ deferPersistentLoad: true })
    await restoreBrowserExtensionContentScripts(sshSession, SSH_ROUTE_PROFILE_ID, extension, 1_000)
    expect(sshMock.registerAttempts).toEqual(['ssh-session'])

    // Retire the SSH routed profile (non-idle unload drops only its own session scripts).
    forgetBrowserExtensionContentScriptRestore(sshSession, extension.id)
    forgetBrowserExtensionSessionContentScripts(SSH_ROUTE_PROFILE_ID, extension.id)
    sshMock.simulateIdleUnloadAndReload()
    sshMock.registerAttempts.length = 0
    await restoreBrowserExtensionContentScripts(sshSession, SSH_ROUTE_PROFILE_ID, extension, 1_000)
    expect(sshMock.registerAttempts).toEqual([])

    // Local and This-device profiles still restore only their own session scripts.
    forgetBrowserExtensionContentScriptRestore(session, extension.id)
    localMock.simulateIdleUnloadAndReload({ deferPersistentLoad: true })
    await restoreBrowserExtensionContentScripts(session, PROFILE_ID, extension, 1_000)
    expect(localMock.registerAttempts).toEqual(['local-session'])

    forgetBrowserExtensionContentScriptRestore(thisDeviceSession, extension.id)
    thisDeviceMock.simulateIdleUnloadAndReload({ deferPersistentLoad: true })
    await restoreBrowserExtensionContentScripts(
      thisDeviceSession,
      THIS_DEVICE_ROUTE_PROFILE_ID,
      extension,
      1_000
    )
    expect(thisDeviceMock.registerAttempts).toEqual(['device-session'])
  })

  it('refreshes the session-script mirror when a method-first call rejects', async () => {
    const mock = createMockChrome({})
    registerSession(session, PROFILE_ID, mock)

    await runBrowserExtensionContentScriptMethod(
      session,
      PROFILE_ID,
      extension,
      'registerContentScripts',
      [[{ id: 'ephemeral', js: ['ephemeral.js'], persistAcrossSessions: false }]]
    )

    forgetBrowserExtensionContentScriptRestore(session, extension.id)
    mock.simulateIdleUnloadAndReload()
    mock.registerAttempts.length = 0
    mock.registeredInputs.length = 0
    mock.setNormalizeOnRegister((script) =>
      script.id === 'ephemeral' ? { ...script, runAt: 'document_start' } : script
    )
    mock.setOnBeforeRegister((script) =>
      script.id === 'bad' ? 'Could not load file missing.js' : undefined
    )

    await expect(
      runBrowserExtensionContentScriptMethod(
        session,
        PROFILE_ID,
        extension,
        'registerContentScripts',
        [[{ id: 'bad', js: ['missing.js'], persistAcrossSessions: false }]]
      )
    ).rejects.toThrow('Could not load file missing.js')

    expect(mock.registerAttempts).toEqual(['ephemeral', 'bad'])

    // Explicit restore right after must be a no-op because restore already completed.
    await restoreBrowserExtensionContentScripts(session, PROFILE_ID, extension, 1_000)
    expect(mock.registerAttempts).toEqual(['ephemeral', 'bad'])

    // Without any intervening succeeding call, a second idle resume must use the refreshed mirror.
    forgetBrowserExtensionContentScriptRestore(session, extension.id)
    mock.simulateIdleUnloadAndReload()
    mock.setOnBeforeRegister(undefined)
    mock.setNormalizeOnRegister(undefined)
    mock.registeredInputs.length = 0

    await restoreBrowserExtensionContentScripts(session, PROFILE_ID, extension, 1_000)
    expect(mock.registeredInputs).toEqual([
      {
        id: 'ephemeral',
        js: ['ephemeral.js'],
        persistAcrossSessions: false,
        runAt: 'document_start'
      }
    ])

    await expect(
      runBrowserExtensionContentScriptMethod(
        session,
        PROFILE_ID,
        extension,
        'getRegisteredContentScripts',
        []
      )
    ).resolves.toEqual([
      {
        id: 'ephemeral',
        js: ['ephemeral.js'],
        persistAcrossSessions: false,
        runAt: 'document_start'
      }
    ])
  })

  it('loads legacy profile-state.json contentScripts and omits it on write', async () => {
    const dir = makeTempDir('orca-profile-state-legacy-')
    const statePath = join(dir, 'profile-state.json')
    writeFileSync(
      statePath,
      JSON.stringify({
        [PROFILE_ID]: {
          [extension.id]: {
            grantedPermissions: ['tabs'],
            contentScripts: [{ id: 'autofill', js: ['autofill.js'] }],
            lastLoaded: { extensionVersion: '2.0.0', chromiumVersion: '135.0.0.0' }
          }
        }
      })
    )

    const store = new BrowserExtensionProfileStateStore(dir)
    try {
      const loaded = store.read(PROFILE_ID, extension.id)
      expect(loaded.grantedPermissions).toEqual(['tabs'])
      expect(loaded.lastLoaded).toEqual({
        extensionVersion: '2.0.0',
        chromiumVersion: '135.0.0.0'
      })
      expect('contentScripts' in loaded).toBe(false)

      store.update(PROFILE_ID, extension.id, (current) => ({
        ...current,
        openSidePanelOnActionClick: true
      }))
      await store.flush()

      const savedEntry = readSavedExtensionEntry(statePath, PROFILE_ID, extension.id)
      expect(savedEntry).toMatchObject({
        grantedPermissions: ['tabs'],
        lastLoaded: { extensionVersion: '2.0.0', chromiumVersion: '135.0.0.0' },
        openSidePanelOnActionClick: true
      })
      expect('contentScripts' in savedEntry).toBe(false)
    } finally {
      await store.close()
    }
  })
})
