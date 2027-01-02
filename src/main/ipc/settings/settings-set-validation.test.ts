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
import { SettingsUpdate } from '#shared/rpc-contract/client-ui/client-settings-params'
import { resolveHostOwnedSetting } from '#shared/settings/host-owned-settings'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  closeTestStores,
  createStore,
  dataFile,
  readPersistedStateJson,
  testState,
  writePersistedStateJson
} from '../../persistence/persistence-test-harness'
import { StoreRuntimeState } from '../../persistence/loading-store/store-runtime-state'
import { LoadedCohortMigrationOperations } from '../../persistence/loading-store/profile-loading/loaded-cohort-migrations'
import { LoadedStateParsingOperations } from '../../persistence/loading-store/profile-loading/loaded-state-parsing'
import { SettingsFileService } from '../../settings-file/settings-file-service'
import { agentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { handleSettingsSet, type SettingsSetHostEffects } from './settings-set-handler'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s, 'utf-8'),
    decryptString: (b: Buffer) => b.toString('utf-8')
  }
}))
vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

const event = { sender: { id: 42 } }
const services: SettingsFileService[] = []
let root = ''
type TestStore = ReturnType<typeof createStore>
const set = (store: TestStore, args: Partial<GlobalSettings>, fx?: SettingsSetHostEffects) =>
  handleSettingsSet(store, undefined, event, args, undefined, fx)
const sendRaw = (store: TestStore, payload: unknown, fx?: SettingsSetHostEffects) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests intentionally send untyped/malformed IPC payloads to verify runtime validation.
  set(store, payload as Partial<GlobalSettings>, fx)
const flushClose = async (store: TestStore) => {
  await store.flushPendingOrThrowAsync()
  await closeTestStores()
}
const loadAuthority = () => {
  const rt = new StoreRuntimeState({ dataFile: dataFile() })
  const loaded = new LoadedStateParsingOperations(
    rt,
    new LoadedCohortMigrationOperations(rt)
  ).loadFromAuthority(readPersistedStateJson())
  return { rt, loaded }
}
const pairs = (s: string) => Object.fromEntries(s.split(';').map((p) => p.split(':')))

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
    await set(store, { theme: 'light', terminalFontSize: 15 })
    await store.flushPendingOrThrowAsync()
    const base = store.getSettings()
    const fx = { onThemeChanged: vi.fn(), applySideEffects: vi.fn() }
    const badSingle: Record<string, unknown> = {
      ...pairs(
        'theme:corrupt-theme;diffDefaultView:invalid-view;branchPrefix:bogus;terminalFontWeight:not-a-weight;terminalInactivePaneOpacity:not-a-number;nestWorkspaces:yes;agentStatusHooksEnabled:nope;localAccountRuntime:mars;terminalGpuAcceleration:warp-drive;sourceControlViewMode:matrix;prAutoRefresh:every-microsecond;defaultTuiAgent:bogus-agent;disabledTuiAgents:corrupt;newTabMenuLayout:corrupt;__unknownInjectedKey__:SECRET_VALUE_MUST_NOT_LEAK'
      ),
      editorAutoSaveDelayMs: Number.NaN,
      terminalMinimumContrastRatio: 0,
      nativeChatIdleStopMinutes: -5,
      prBotAuthorOverrides: 12345,
      agentDefaultArgs: { bogus: '--flag' },
      codexManagedAccounts: [{ bogus: 'not-an-account' }],
      notifications: { customSoundVolume: 999 },
      terminalQuickCommandsUnavailable: [{ prototype: 'bad' }],
      keybindings: { foo: Object.assign([], { length: 1 }) },
      nativeChatSessionOptions: { codex: { interactive: { model: 42 } } },
      unifiedSidebarView: { threadGroupBy: 'workspace-status' }
    }
    const badFix = {
      agentId: 'codex',
      launchPreferences: {
        agentId: 'codex',
        modelSelection: { base: 'default', model: { agentId: 'codex', value: '   ' } }
      }
    }
    const badGh = {
      pinned: [],
      recent: [],
      activeProject: null,
      lastViewByProject: { constructor: { viewId: 'x' } }
    }
    const badNonPlain = [null, undefined, ['theme'], new Date(0), new Map([['theme', 'dark']])]
    const invalidPayloads: unknown[] = [
      ...badNonPlain,
      ...Object.entries(badSingle).map(([k, v]) => ({ [k]: v })),
      { theme: 'dark', terminalFontSize: -999 },
      { agentCmdOverrides: 'corrupt-string', agentYoloDefaultsMigrated: false },
      { voice: { ...base.voice, enabled: 'yes', sttModel: 12345 } },
      { sourceControlAi: { ...base.sourceControlAi, actions: { fixChecks: badFix } } },
      JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":true}}'),
      { githubProjects: badGh },
      { theme: 'dark', nativeChatAppearance: { fontSize: -5 } },
      ...Object.entries({ codeFontSize: 99, lineHeight: 0.5, contrast: 200 }).map(([k, v]) => ({
        nativeChatAppearance: { [k]: v }
      })),
      { theme: undefined }
    ]
    for (const payload of invalidPayloads) {
      await expect(sendRaw(store, payload, fx)).rejects.toThrow(/Invalid settings update/)
    }
    await expect(
      sendRaw(store, { __unknownInjectedKey__: 'SECRET_VALUE_MUST_NOT_LEAK' }, fx)
    ).rejects.not.toThrow(/SECRET_VALUE_MUST_NOT_LEAK/)
    expect(fx.onThemeChanged).not.toHaveBeenCalled()
    expect(fx.applySideEffects).not.toHaveBeenCalled()
    expect(store.getSettings()).toMatchObject({
      theme: 'light',
      terminalFontSize: 15,
      agentCmdOverrides: {}
    })
    await flushClose(store)
    const reopened = createStore().getSettings()
    expect(reopened).toMatchObject({ theme: 'light', terminalFontSize: 15 })
    expect(Reflect.get(reopened, '__unknownInjectedKey__')).toBeUndefined()
    expect(Object.hasOwn(reopened, '__proto__')).toBe(false)
  })
  it('never mirrors rejected values into settings.json across restart', async () => {
    const settingsJsonPath = join(root, 'settings.json')
    writeFileSync(settingsJsonPath, JSON.stringify({ 'appearance.theme': 'light' }, null, 2))
    const store = createStore()
    const service = new SettingsFileService(store, settingsJsonPath)
    services.push(service)
    await service.start()
    await expect(
      sendRaw(store, { theme: 'corrupt-theme', terminalFontSize: -999 })
    ).rejects.toThrow(/Invalid settings update/)
    await store.flushPendingOrThrowAsync()
    const onDisk = JSON.parse(readFileSync(settingsJsonPath, 'utf-8'))
    expect(onDisk['appearance.theme']).toBe('light')
    expect(onDisk['terminal.fontSize']).toBeUndefined()
    expect(service.getStatus().invalidKeys).toEqual([])
    await service.close()
    services.pop()
    await closeTestStores()
    const reopened = createStore().getSettings()
    expect(reopened.theme).toBe('light')
    expect(reopened.terminalFontSize).toBeGreaterThan(0)
  })
  it('admits valid desktop edits, explicit clears, optional undefined fields, and ignored protected keys', async () => {
    for (const [k, v] of Object.entries(getDefaultPersistedState(testState.dir).settings)) {
      if (v !== undefined) {
        expect(isValidGlobalSettingValue(k, v, 'read'), `default ${k}`).toBe(true)
      }
    }
    const store = createStore()
    const themes: GlobalSettings['theme'][] = []
    for (const theme of ['dark', 'light', 'system'] as const) {
      await set(store, { theme }, { onThemeChanged: (next) => themes.push(next) })
    }
    expect(themes).toEqual(['dark', 'light', 'system'])

    await set(store, {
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
    for (const opts of [
      { codex: { interactive: { model: 'a' } } },
      { codex: { valuesByModel: { m: { a: true } } } }
    ]) {
      await sendRaw(store, { nativeChatSessionOptions: opts })
    }
    const clears = Object.fromEntries(
      'editorFontSize editorFontWeight editorLineHeight avatarGenerationAgent terminalColorOverrides terminalDefaultShellArgs terminalMinimumContrastRatio terminalWordSeparator'
        .split(' ')
        .map((k) => [k, undefined])
    )
    const actions = {
      ...store.getSettings().sourceControlAi?.actions,
      commitMessage: { commandInputTemplate: '{basePrompt}', agentArgs: undefined }
    }
    const expected = {
      notifications: { enabled: false },
      worktreeVisibilityDefaults: { external: 'show' },
      providerAccountOrder: { claude: ['acc-1'] },
      agentCmdOverrides: { claude: '/usr/local/bin/claude' }
    }
    const nca = { fontSize: 16, codeFontSize: 14, contrast: 110 }
    await sendRaw(store, {
      ...clears,
      ...expected,
      nativeChatAppearance: { ...nca, lineHeight: 1.5 },
      sourceControlAi: { ...store.getSettings().sourceControlAi!, actions },
      // Protected and retired keys remain ignored without failing valid siblings.
      telemetry: { installId: 'spoofed' },
      activeRuntimeEnvironmentId: 'spoofed-env',
      terminalScrollbackBytes: 12345
    })
    expect(store.getSettings().nativeChatAppearance).toEqual(nca)
    await sendRaw(store, { nativeChatAppearance: undefined })
    await flushClose(store)
    const r = createStore().getSettings()
    expect(r).toMatchObject({ ...expected, activeRuntimeEnvironmentId: null })
    for (const k of ['nativeChatAppearance', ...Object.keys(clears)]) {
      expect(Reflect.get(r, k)).toBeUndefined()
    }
    expect(r.telemetry?.installId).not.toBe('spoofed')
    // aiVaultSearch nullable range: admits null, 1, and 30 across restart while rejecting -1.
    await expect(
      sendRaw(createStore(), { aiVaultSearch: { enabled: true, historyDays: -1 } })
    ).rejects.toThrow(/Invalid settings update: aiVaultSearch/)
    await closeTestStores()
    for (const historyDays of [null, 1, 30]) {
      const s = createStore()
      await set(s, { aiVaultSearch: { enabled: true, historyDays } })
      await flushClose(s)
      const { rt, loaded } = loadAuthority()
      expect(rt.load.needsSave).toBe(false)
      expect(loaded.settings.aiVaultSearch).toEqual({ enabled: true, historyDays })
    }
  })
  it('preserves stored opaque extras across echoes and same-row renames while rejecting new or altered unknown keys', async () => {
    await flushClose(createStore())
    const settled = JSON.parse(readPersistedStateJson())
    const reg = { id: 'reg', version: '1.0', distribution: 'npx' as const }
    const acpBase = { id: 'myagent', name: 'My Agent', command: 'test', args: [] }
    const acp1 = {
      ...acpBase,
      future: true,
      permissionModes: { ask: 'ask', futurePerm: true },
      registry: { ...reg, futureReg: 'v2' }
    }
    const acp2 = { id: 'other', name: 'Other', command: 'other', args: [] }
    const cli1 = { id: 'mycli', name: 'My CLI', command: 'mycli', args: [], future: true }
    const cli2 = { id: 'cli2', name: 'CLI 2', command: 'cli2', args: [] }
    const ghRow = (n: number) => ({ owner: 'org', ownerType: 'organization' as const, number: n })
    const [p1, p2, p3] = [ghRow(1), { ...ghRow(2), future: 'keep' }, ghRow(3)]
    const gh = { pinned: [p1, p2], recent: [], lastViewByProject: {}, activeProject: null }
    Object.assign(settled.settings, {
      voice: { ...settled.settings.voice, enabled: false, future: true },
      nativeChatAppearance: { fontSize: 16, future: true },
      unifiedSidebarView: { threadGroupBy: 'workspace-status', newChatsStartIn: 'last' },
      sourceControlAi: { ...settled.settings.sourceControlAi, futurePreference: 'keep' },
      customAcpAgents: [acp1, acp2],
      customCliAgents: [cli1, cli2],
      githubProjects: gh
    })
    writePersistedStateJson(dataFile(), JSON.stringify(settled))
    const store = createStore()
    const cur = store.getSettings()
    expect(resolveHostOwnedSetting(cur, 'customAcpAgents')).toEqual([acp1, acp2])
    expect(resolveHostOwnedSetting(cur, 'customCliAgents')).toEqual([cli1, cli2])
    // Reject transferring project 2's future key onto project 1 or attaching it onto brand-new project 3.
    const acp = (x: unknown) => ({ customAcpAgents: [x] })
    const cli = (x: unknown) => ({ customCliAgents: [x] })
    const rejected: readonly (readonly [string, unknown])[] = [
      ['voice', { voice: { ...cur.voice, bogus: 1 } }],
      ['voice', { voice: { ...cur.voice, future: false } }],
      ['sourceControlAi', { sourceControlAi: { ...cur.sourceControlAi, futurePreference: 'bad' } }],
      ['sourceControlAi', { sourceControlAi: { ...cur.sourceControlAi, bogus: 1 } }],
      ['commitMessageAi', { commitMessageAi: { ...cur.commitMessageAi, bogus: 1 } }],
      ['nativeChatAppearance', { nativeChatAppearance: { bogus: 1 } }],
      ['customAcpAgents', acp({ ...acp1, future: false })],
      ['customAcpAgents', acp({ ...acp2, future: 'new' })],
      ['customAcpAgents', acp({ ...acp2, permissionModes: { ask: 'ask', future: true } })],
      ['customAcpAgents', acp({ ...acp1, registry: { ...reg, futureReg: 'tampered' } })],
      ['customCliAgents', cli({ ...cli1, future: false })],
      ['customCliAgents', cli({ ...cli2, future: 'new' })],
      ['githubProjects', { githubProjects: { ...gh, pinned: [{ ...p1, future: 'keep' }, p2] } }],
      ['githubProjects', { githubProjects: { ...gh, pinned: [p1, p2, { ...p3, future: 'keep' }] } }]
    ]
    for (const [key, payload] of rejected) {
      await expect(sendRaw(store, payload)).rejects.toThrow(
        new RegExp(`Invalid settings update: ${key}`)
      )
    }
    expect(SettingsUpdate.safeParse(cli({ ...cli2, future: 'new' })).success).toBe(false)
    expect(SettingsUpdate.safeParse(acp({ ...acp2, future: 'new' })).success).toBe(false)
    const cm = { ...cur.commitMessageAi!, futurePreference: 'keep' }
    const cmOk = (p: object) =>
      isValidGlobalSettingValue('commitMessageAi', { ...cm, ...p }, 'write', cm)
    expect([cmOk({ enabled: false }), cmOk({ futurePreference: 'bad' })]).toEqual([true, false])
    // Same-row rename omits future, permissionModes.futurePerm, and registry.futureReg; unpinning p1 shifts p2 to index 0.
    await set(store, {
      voice: { ...cur.voice!, enabled: true },
      nativeChatAppearance: resetNativeChatAppearanceSettings(cur.nativeChatAppearance),
      unifiedSidebarView: { ...cur.unifiedSidebarView, newChatsStartIn: 'new' },
      sourceControlAi: { ...cur.sourceControlAi!, enabled: false },
      customAcpAgents: [
        { ...acp2, name: 'Other Edited' },
        { ...acpBase, name: 'Renamed', permissionModes: { ask: 'ask' }, registry: reg }
      ],
      customCliAgents: [
        { ...cli2, name: 'CLI 2 Edited' },
        { id: 'mycli', name: 'CLI Renamed', command: 'mycli', args: [] }
      ],
      githubProjects: { ...gh, pinned: [p2] }
    })
    await flushClose(store)
    const { rt, loaded } = loadAuthority()
    expect(rt.load.needsSave).toBe(false)
    expect(loaded.settings).toMatchObject({
      voice: { enabled: true, future: true },
      nativeChatAppearance: { future: true },
      unifiedSidebarView: { threadGroupBy: 'workspace-status', newChatsStartIn: 'new' },
      sourceControlAi: { enabled: false, futurePreference: 'keep' },
      customAcpAgents: [
        { ...acp2, name: 'Other Edited' },
        { ...acp1, name: 'Renamed' }
      ],
      customCliAgents: [
        { ...cli2, name: 'CLI 2 Edited' },
        { ...cli1, name: 'CLI Renamed' }
      ],
      githubProjects: { pinned: [p2] }
    })
    // Intentional removal of optional sections and sibling rows stays removed while row extras survive.
    const store2 = createStore()
    const stripped = { id: 'myagent', name: 'Stripped', command: 'other', args: [] }
    await set(store2, { customAcpAgents: [stripped] })
    expect(store2.getSettings().customAcpAgents).toEqual([{ ...stripped, future: true }])
  })
  it('reads current theme after an overlapping flush and visits agentDefaultEnv entries once', async () => {
    let envReads = 0
    const envEntry = Object.defineProperty({}, 'FOO', {
      enumerable: true,
      get: () => ((envReads += 1), 'bar')
    })
    validateDesktopSettingsUpdate({ agentDefaultEnv: { claude: envEntry } })
    expect(envReads).toBe(1)
    const store = createStore()
    const themes: GlobalSettings['theme'][] = []
    const { promise: firstGate, resolve: releaseFirst } = Promise.withResolvers<void>()
    const realFlush = store.updateSettingsAndFlush.bind(store)
    let calls = 0
    vi.spyOn(store, 'updateSettingsAndFlush').mockImplementation(async (updates, opts) => {
      if (++calls === 1) {
        store.updateSettings(updates, opts)
        await firstGate
        return store.getSettings()
      }
      return realFlush(updates, opts)
    })
    const fx = { onThemeChanged: (next: GlobalSettings['theme']) => themes.push(next) }
    const first = set(store, { theme: 'dark', alwaysForceDeleteWorktrees: false }, fx)
    await set(store, { theme: 'light' }, fx)
    releaseFirst()
    await first
    expect(store.getSettings().theme).toBe('light')
    expect(themes).toEqual(['light', 'light'])
  })

  it('defaults zcodePlanKeyUsageOnly to false, persists toggles across reload, and expires cached ZCode catalogs', async () => {
    const store = createStore()
    expect(store.getSettings().zcodePlanKeyUsageOnly).toBe(false)
    await set(store, { zcodePlanSite: 'bigmodel' })

    const expireSpy = vi.spyOn(agentModelCatalogStore, 'expireAgent')
    const clearUnavailableSpy = vi.spyOn(agentModelCatalogStore, 'clearAgentUnavailable')
    try {
      await expect(sendRaw(store, { zcodePlanKeyUsageOnly: 'yes' })).rejects.toThrow(
        /Invalid settings update/
      )
      await set(store, { zcodePlanKeyUsageOnly: true })
      expect(store.getSettings().zcodePlanKeyUsageOnly).toBe(true)
      expect(store.getSettings().zcodePlanSite).toBe('bigmodel')
      expect(expireSpy).toHaveBeenCalledWith('zcode')
      expect(clearUnavailableSpy).toHaveBeenCalledWith('zcode', 'notSignedIn')

      await flushClose(store)
      const { loaded } = loadAuthority()
      expect(loaded.settings.zcodePlanKeyUsageOnly).toBe(true)
      expect(loaded.settings.zcodePlanSite).toBe('bigmodel')

      expireSpy.mockClear()
      clearUnavailableSpy.mockClear()
      const reopened = createStore()
      expect(reopened.getSettings().zcodePlanKeyUsageOnly).toBe(true)
      await set(reopened, { zcodePlanKeyUsageOnly: false })
      expect(reopened.getSettings().zcodePlanKeyUsageOnly).toBe(false)
      expect(expireSpy).toHaveBeenCalledWith('zcode')
      expect(clearUnavailableSpy).toHaveBeenCalledWith('zcode', 'notSignedIn')
    } finally {
      expireSpy.mockRestore()
      clearUnavailableSpy.mockRestore()
    }
  })
})
