import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { Store } from '../../../persistence/loading-store/store'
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

vi.mock('electron', () => ({
  app: {
    getPath: () => testState.userDataDir
  }
}))

vi.mock(import('node:os'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    homedir: () => testState.fakeHomeDir
  }
})

// CodexRuntimeHomeService takes the Store class; the harness double implements only what it reads.
function asStore(store: ReturnType<typeof createStore>): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime-home service reads only getSettings and updateSettings, which the double implements; Store is a class, so a structural double cannot satisfy it without the cast.
  return store as unknown as Store
}

beforeEach(() => {
  installFakeAppEnvironment({ getPath: () => testState.userDataDir })
  setupRuntimeHomeTest()
})

afterEach(() => {
  teardownRuntimeHomeTest()
})

it("launches a chat's own Codex account in its home and leaves the selection alone", async () => {
  const account = (id: string) =>
    createCodexAccountRecord(
      id,
      `${id}@example.com`,
      `acct-${id}`,
      createManagedAuth(
        testState.userDataDir,
        id,
        createCodexAuthJson(`${id}@example.com`, `acct-${id}`, id)
      )
    )
  const personal = account('personal')
  const work = account('work')
  const store = createStore(
    createSettings({
      codexManagedAccounts: [personal, work],
      activeCodexManagedAccountId: 'personal',
      activeCodexManagedAccountIdsByRuntime: { host: 'personal', wsl: {} }
    })
  )
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
  const service = new CodexRuntimeHomeService(asStore(store))

  expect(service.resolveHostCodexHomePathForLaunchReadOnly({}, 'work')).toBe(work.managedHomePath)
  expect(await service.prepareForCodexLaunchAsync(undefined, {}, { ownAccountId: 'work' })).toBe(
    work.managedHomePath
  )
  expect(store.getSettings().activeCodexManagedAccountId).toBe('personal')
  expect(await service.prepareForCodexLaunchAsync(undefined, {})).toBe(personal.managedHomePath)

  // An account removed since follows the selection instead of failing the launch.
  expect(service.resolveHostCodexHomePathForLaunchReadOnly({}, 'gone')).toBe(
    personal.managedHomePath
  )
  expect(await service.prepareForCodexLaunchAsync(undefined, {}, { ownAccountId: 'gone' })).toBe(
    personal.managedHomePath
  )
})
