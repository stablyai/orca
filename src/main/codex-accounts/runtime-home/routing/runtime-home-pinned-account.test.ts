import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Store } from '../../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { createSettings } from '../runtime-home-settings-test-fixtures'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth,
  createStore,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home-service-test-harness'

vi.mock('electron', () => ({ app: { getPath: () => testState.userDataDir } }))
beforeEach(() => installFakeAppEnvironment({ getPath: () => testState.userDataDir }))
vi.mock(import('node:os'), async (importOriginal) => ({
  ...(await importOriginal()),
  homedir: () => testState.fakeHomeDir
}))

function asStore(store: ReturnType<typeof createStore>): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service reads only getSettings and updateSettings, which the double implements.
  return store as unknown as Store
}

const selectionOf = (settings: GlobalSettings) => ({
  host: settings.activeCodexManagedAccountIdsByRuntime?.host ?? null,
  legacy: settings.activeCodexManagedAccountId ?? null
})

describe('Codex launches pinned to a saved account (a bot’s)', () => {
  beforeEach(() => setupRuntimeHomeTest())
  afterEach(() => teardownRuntimeHomeTest())

  async function setup() {
    const homeA = createManagedAuth(
      testState.userDataDir,
      'account-a',
      createCodexAuthJson('a@example.test', 'acct-a', 'a')
    )
    const homeB = createManagedAuth(
      testState.userDataDir,
      'account-b',
      createCodexAuthJson('b@example.test', 'acct-b', 'b')
    )
    const homeC = createManagedAuth(
      testState.userDataDir,
      'account-c',
      createCodexAuthJson('c@example.test', 'acct-c', 'c')
    )
    const store = createStore(
      createSettings({
        codexManagedAccounts: [
          createCodexAccountRecord('account-a', 'a@example.test', 'acct-a', homeA),
          createCodexAccountRecord('account-b', 'b@example.test', 'acct-b', homeB),
          createCodexAccountRecord('account-c', 'c@example.test', 'acct-c', homeC)
        ],
        activeCodexManagedAccountId: 'account-c',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-c', wsl: {} }
      })
    )
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))
    return { service, store, homeA, homeB, homeC }
  }

  it('launches A and B concurrently in their own homes, never the selection’s, and leaves the selection alone', async () => {
    const { service, store, homeA, homeB, homeC } = await setup()
    const before = selectionOf(store.getSettings())

    const [a, b, unpinned] = await Promise.all([
      service.prepareForCodexLaunchAsync(undefined, {}, { pinnedAccountId: 'account-a' }),
      service.prepareForCodexLaunchAsync(undefined, {}, { pinnedAccountId: 'account-b' }),
      service.prepareForCodexLaunchAsync(undefined, {})
    ])

    expect(a).toBe(homeA)
    expect(b).toBe(homeB)
    // An unpinned launch keeps following the selection.
    expect(unpinned).toBe(homeC)
    expect(readFileSync(join(a!, 'auth.json'), 'utf-8')).toContain('acct-a')
    expect(readFileSync(join(b!, 'auth.json'), 'utf-8')).toContain('acct-b')
    expect(selectionOf(store.getSettings())).toEqual(before)
    expect(service.resolveHostCodexHomePathForLaunchReadOnly({}, 'account-a')).toBe(homeA)
    expect(service.resolveHostCodexHomePathForLaunchReadOnly({}, 'account-b')).toBe(homeB)
  })

  it('keeps a pinned launch on its account when the global selection changes', async () => {
    const { service, store, homeA, homeB } = await setup()
    store.updateSettings({
      activeCodexManagedAccountId: 'account-b',
      activeCodexManagedAccountIdsByRuntime: { host: 'account-b', wsl: {} }
    })

    expect(
      await service.prepareForCodexLaunchAsync(undefined, {}, { pinnedAccountId: 'account-a' })
    ).toBe(homeA)
    expect(await service.prepareForCodexLaunchAsync(undefined, {})).toBe(homeB)
  })

  it('refuses a removed account clearly while another pinned account keeps launching', async () => {
    const { service, store, homeB } = await setup()
    const settings = store.getSettings()
    store.updateSettings({
      codexManagedAccounts: settings.codexManagedAccounts.filter(({ id }) => id !== 'account-a')
    })
    const { CodexPinnedAccountUnavailableError } =
      await import('../../managed-homes/codex-pinned-account-error')

    await expect(
      service.prepareForCodexLaunchAsync(undefined, {}, { pinnedAccountId: 'account-a' })
    ).rejects.toThrow(CodexPinnedAccountUnavailableError)
    expect(() => service.resolveHostCodexHomePathForLaunchReadOnly({}, 'account-a')).toThrow(
      /no longer saved/
    )
    expect(
      await service.prepareForCodexLaunchAsync(undefined, {}, { pinnedAccountId: 'account-b' })
    ).toBe(homeB)
  })

  it('refuses a pinned account whose home lost its ownership marker without clearing the selection', async () => {
    const { service, store, homeA } = await setup()
    rmSync(join(homeA, '.orca-managed-home'))
    const before = selectionOf(store.getSettings())

    await expect(
      service.prepareForCodexLaunchAsync(undefined, {}, { pinnedAccountId: 'account-a' })
    ).rejects.toThrow(/unusable home/)
    expect(selectionOf(store.getSettings())).toEqual(before)
  })
})
