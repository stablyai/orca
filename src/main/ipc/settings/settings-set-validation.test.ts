import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import {
  isValidGlobalSettingValue,
  validateDesktopSettingsUpdate
} from '#shared/desktop-settings/desktop-settings-update-schema'
import { resetNativeChatAppearanceSettings } from '#shared/native-chat/settings/native-chat-appearance-settings'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  closeTestStores,
  createStore,
  readPersistedStateJson,
  testState,
  writePersistedStateJson
} from '../../persistence/persistence-test-harness'
import { SettingsFileService } from '../../settings-file/settings-file-service'
import { handleSettingsSet, type SettingsSetHostEffects } from './settings-set-handler'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))
vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

const event = { sender: { id: 42 } }
const services: SettingsFileService[] = []
let root = ''

function sendRawSettingsSet(
  store: ReturnType<typeof createStore>,
  payload: unknown,
  effects?: SettingsSetHostEffects
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests intentionally send untyped/malformed IPC payloads to verify runtime validation.
  const rawArgs = payload as Partial<GlobalSettings>
  return handleSettingsSet(store, undefined, event, rawArgs, undefined, effects)
}

describe('settings:set validation and restart persistence (STA-6266)', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-settings-set-'))
    testState.dir = join(root, 'profile')
    mkdirSync(testState.dir, { recursive: true })
  })

  afterEach(async () => {
    await Promise.all(services.splice(0).map((service) => service.close()))
    await closeTestStores()
    rmSync(root, { recursive: true, force: true })
  })

  it('rejects malformed, mixed, unknown, non-plain, and reserved payloads without mutating SQLite across restart', async () => {
    const store = createStore()
    await handleSettingsSet(store, undefined, event, { theme: 'light', terminalFontSize: 15 })
    await store.flushPendingOrThrowAsync()
    const baseline = store.getSettings()
    const onThemeChanged = vi.fn()
    const applySideEffects = vi.fn()
    const effects = { onThemeChanged, applySideEffects }

    const invalidPayloads: unknown[] = [
      null,
      undefined,
      ['theme'],
      new Date(0),
      new Map([['theme', 'dark']]),
      { theme: 'corrupt-theme' },
      { theme: 'dark', terminalFontSize: -999 },
      { diffDefaultView: 'invalid-view' },
      { branchPrefix: 'bogus' },
      { terminalFontWeight: 'not-a-weight' },
      { terminalInactivePaneOpacity: 'not-a-number' },
      { editorAutoSaveDelayMs: Number.NaN },
      { terminalMinimumContrastRatio: 0 },
      { nativeChatIdleStopMinutes: -5 },
      { nestWorkspaces: 'yes' },
      { agentStatusHooksEnabled: 'nope' },
      { localAccountRuntime: 'mars' },
      { terminalGpuAcceleration: 'warp-drive' },
      { sourceControlViewMode: 'matrix' },
      { prAutoRefresh: 'every-microsecond' },
      { defaultTuiAgent: 'bogus-agent' },
      { disabledTuiAgents: 'corrupt' },
      { prBotAuthorOverrides: 12345 },
      { newTabMenuLayout: 'corrupt' },
      { agentDefaultArgs: { bogus: '--flag' } },
      { agentCmdOverrides: 'corrupt-string', agentYoloDefaultsMigrated: false },
      { voice: { ...baseline.voice, enabled: 'yes', sttModel: 12345 } },
      { codexManagedAccounts: [{ bogus: 'not-an-account' }] },
      { notifications: { customSoundVolume: 999 } },
      {
        sourceControlAi: {
          ...baseline.sourceControlAi,
          actions: {
            fixChecks: {
              agentId: 'codex',
              launchPreferences: {
                agentId: 'codex',
                modelSelection: { base: 'default', model: { agentId: 'codex', value: '   ' } }
              }
            }
          }
        }
      },
      { __unknownInjectedKey__: 'SECRET_VALUE_MUST_NOT_LEAK' },
      JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":true}}'),
      {
        githubProjects: {
          pinned: [],
          recent: [],
          activeProject: null,
          lastViewByProject: { constructor: { viewId: 'x' } }
        }
      },
      { terminalQuickCommandsUnavailable: [{ prototype: 'bad' }] },
      { keybindings: { foo: Object.assign([], { length: 1 }) } },
      { theme: 'dark', nativeChatAppearance: { fontSize: -5 } },
      { nativeChatAppearance: { codeFontSize: 99 } },
      { nativeChatAppearance: { lineHeight: 0.5 } },
      { nativeChatAppearance: { contrast: 200 } },
      { theme: undefined }
    ]

    for (const payload of invalidPayloads) {
      await expect(sendRawSettingsSet(store, payload, effects)).rejects.toThrow(
        /Invalid settings update/
      )
    }
    await expect(
      sendRawSettingsSet(store, { __unknownInjectedKey__: 'SECRET_VALUE_MUST_NOT_LEAK' }, effects)
    ).rejects.not.toThrow(/SECRET_VALUE_MUST_NOT_LEAK/)

    expect(onThemeChanged).not.toHaveBeenCalled()
    expect(applySideEffects).not.toHaveBeenCalled()
    expect(store.getSettings().theme).toBe('light')
    expect(store.getSettings().terminalFontSize).toBe(15)
    expect(store.getSettings().agentCmdOverrides).toEqual({})

    await store.flushPendingOrThrowAsync()
    await closeTestStores()

    const reopened = createStore()
    expect(reopened.getSettings().theme).toBe('light')
    expect(reopened.getSettings().terminalFontSize).toBe(15)
    expect(Reflect.get(reopened.getSettings(), '__unknownInjectedKey__')).toBeUndefined()
    expect(Object.hasOwn(reopened.getSettings(), '__proto__')).toBe(false)
  })

  it('never mirrors rejected values into settings.json across restart', async () => {
    const settingsJsonPath = join(root, 'settings.json')
    writeFileSync(settingsJsonPath, JSON.stringify({ 'appearance.theme': 'light' }, null, 2))
    const store = createStore()
    const service = new SettingsFileService(store, settingsJsonPath)
    services.push(service)
    await service.start()

    await expect(
      sendRawSettingsSet(store, { theme: 'corrupt-theme', terminalFontSize: -999 })
    ).rejects.toThrow(/Invalid settings update/)
    await store.flushPendingOrThrowAsync()

    const onDisk = JSON.parse(readFileSync(settingsJsonPath, 'utf-8'))
    expect(onDisk['appearance.theme']).toBe('light')
    expect(onDisk['terminal.fontSize']).toBeUndefined()
    expect(service.getStatus().invalidKeys).toEqual([])

    await service.close()
    services.pop()
    await closeTestStores()

    const reopened = createStore()
    expect(reopened.getSettings().theme).toBe('light')
    expect(reopened.getSettings().terminalFontSize).toBeGreaterThan(0)
  })

  it('admits valid desktop edits, explicit clears, optional undefined fields, and ignored protected keys', async () => {
    const defaults = getDefaultPersistedState(testState.dir).settings
    for (const [key, value] of Object.entries(defaults)) {
      if (value !== undefined) {
        expect(isValidGlobalSettingValue(key, value, 'read'), `default ${key}`).toBe(true)
      }
    }

    const store = createStore()
    const themes: GlobalSettings['theme'][] = []
    for (const theme of ['dark', 'light', 'system'] as const) {
      await handleSettingsSet(store, undefined, event, { theme }, undefined, {
        onThemeChanged: (next) => themes.push(next)
      })
    }
    expect(themes).toEqual(['dark', 'light', 'system'])

    await handleSettingsSet(store, undefined, event, {
      claudeManagedAccounts: [
        {
          id: 'acc-1',
          email: 'dev@example.com',
          managedAuthPath: '/tmp/claude-1',
          authMethod: 'subscription-oauth',
          createdAt: 1000,
          updatedAt: 2000,
          lastAuthenticatedAt: 2000
        }
      ]
    })
    await sendRawSettingsSet(store, {
      notifications: { enabled: false },
      worktreeVisibilityDefaults: { external: 'show' },
      providerAccountOrder: { claude: ['acc-1'] },
      agentCmdOverrides: { claude: '/usr/local/bin/claude' },
      nativeChatAppearance: { fontSize: 16, codeFontSize: 14, lineHeight: 1.5, contrast: 110 },
      editorFontSize: undefined,
      editorFontWeight: undefined,
      editorLineHeight: undefined,
      avatarGenerationAgent: undefined,
      terminalColorOverrides: undefined,
      terminalMinimumContrastRatio: undefined,
      sourceControlAi: {
        ...store.getSettings().sourceControlAi!,
        actions: {
          ...store.getSettings().sourceControlAi?.actions,
          commitMessage: { commandInputTemplate: '{basePrompt}', agentArgs: undefined }
        }
      },
      // Protected and retired keys remain ignored without failing valid siblings.
      telemetry: { installId: 'spoofed' },
      activeRuntimeEnvironmentId: 'spoofed-env',
      terminalScrollbackBytes: 12345
    })
    expect(store.getSettings().nativeChatAppearance).toEqual({
      fontSize: 16,
      codeFontSize: 14,
      contrast: 110
    })
    await sendRawSettingsSet(store, { nativeChatAppearance: undefined })
    await store.flushPendingOrThrowAsync()
    await closeTestStores()

    const reopened = createStore().getSettings()
    expect(reopened.nativeChatAppearance).toBeUndefined()
    expect(reopened.notifications.enabled).toBe(false)
    expect(reopened.worktreeVisibilityDefaults?.external).toBe('show')
    expect(reopened.providerAccountOrder?.claude).toEqual(['acc-1'])
    expect(reopened.agentCmdOverrides).toEqual({ claude: '/usr/local/bin/claude' })
    expect(reopened.editorFontSize).toBeUndefined()
    expect(reopened.terminalMinimumContrastRatio).toBeUndefined()
    expect(reopened.activeRuntimeEnvironmentId).toBeNull()
    expect(reopened.telemetry?.installId).not.toBe('spoofed')
  })

  it('allows unchanged stored opaque echoes while rejecting new or altered unknown keys', async () => {
    const seedStore = createStore()
    await seedStore.flushPendingOrThrowAsync()
    await closeTestStores()

    const dataFile = join(testState.dir, 'orca-state.json')
    const settled = JSON.parse(readPersistedStateJson())
    settled.settings.voice = { ...settled.settings.voice, enabled: false, future: true }
    settled.settings.nativeChatAppearance = { fontSize: 16, future: true }
    writePersistedStateJson(dataFile, JSON.stringify(settled))

    const store = createStore()
    const voice = store.getSettings().voice!
    await handleSettingsSet(store, undefined, event, {
      voice: { ...voice, enabled: true },
      nativeChatAppearance: resetNativeChatAppearanceSettings(
        store.getSettings().nativeChatAppearance
      )
    })
    await expect(sendRawSettingsSet(store, { voice: { ...voice, bogus: 1 } })).rejects.toThrow(
      /Invalid settings update: voice/
    )
    await expect(sendRawSettingsSet(store, { voice: { ...voice, future: false } })).rejects.toThrow(
      /Invalid settings update: voice/
    )
    await expect(sendRawSettingsSet(store, { nativeChatAppearance: { bogus: 1 } })).rejects.toThrow(
      /Invalid settings update: nativeChatAppearance/
    )

    await store.flushPendingOrThrowAsync()
    await closeTestStores()

    const reopened = createStore().getSettings()
    expect(reopened.voice?.enabled).toBe(true)
    expect(Reflect.get(reopened.voice ?? {}, 'future')).toBe(true)
    expect(reopened.nativeChatAppearance).toEqual({ future: true })
  })

  it('reads current theme after an overlapping flush and visits agentDefaultEnv entries once', async () => {
    let envReads = 0
    const envEntry = Object.defineProperty({}, 'FOO', {
      enumerable: true,
      get: () => {
        envReads += 1
        return 'bar'
      }
    })
    validateDesktopSettingsUpdate({ agentDefaultEnv: { claude: envEntry } })
    expect(envReads).toBe(1)

    const store = createStore()
    const themes: GlobalSettings['theme'][] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const realFlush = store.updateSettingsAndFlush.bind(store)
    let calls = 0
    vi.spyOn(store, 'updateSettingsAndFlush').mockImplementation(async (updates, opts) => {
      calls += 1
      if (calls === 1) {
        store.updateSettings(updates, opts)
        await firstGate
        return store.getSettings()
      }
      return realFlush(updates, opts)
    })

    const first = handleSettingsSet(
      store,
      undefined,
      event,
      { theme: 'dark', alwaysForceDeleteWorktrees: false },
      undefined,
      { onThemeChanged: (next) => themes.push(next) }
    )
    await handleSettingsSet(store, undefined, event, { theme: 'light' }, undefined, {
      onThemeChanged: (next) => themes.push(next)
    })
    releaseFirst()
    await first

    expect(store.getSettings().theme).toBe('light')
    expect(themes).toEqual(['light', 'light'])
  })
})
