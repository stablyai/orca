import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { Store } from '../../../persistence/loading-store/store'
import type { WorkspaceAccountPinStore } from '../../../providers/accounts/workspace-account-pin'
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

let pin: string | undefined
const target = { runtime: 'host' as const, worktreeId: 'folder-1' }

async function createService() {
  const accounts = ['A', 'B'].map((id) =>
    createCodexAccountRecord(
      id,
      `${id}@synthetic.test`,
      id,
      createManagedAuth(
        testState.userDataDir,
        id,
        createCodexAuthJson(`${id}@synthetic.test`, id, id)
      )
    )
  )
  const store = createStore(
    createSettings({
      codexManagedAccounts: accounts,
      activeCodexManagedAccountId: 'A',
      activeCodexManagedAccountIdsByRuntime: { host: 'A', wsl: {} }
    })
  )
  const pinStore: WorkspaceAccountPinStore = {
    getRepoForHost: () => undefined,
    peekWorktreeMetaForHost: () => undefined,
    getFolderWorkspace: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pins read only codexAccountId from a folder workspace.
      ({ codexAccountId: pin }) as unknown as ReturnType<
        NonNullable<WorkspaceAccountPinStore['getFolderWorkspace']>
      >
  }
  const pins = await import('../../../providers/accounts/workspace-account-pin')
  pins.installWorkspaceAccountPinStore(pinStore)
  const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service reads only getSettings and updateSettings, which the double implements.
  return new CodexRuntimeHomeService(store as unknown as Store)
}

/** Moves the pin while the `nth` evidence check awaits. */
function movePinDuring(nth: number, next: string) {
  let calls = 0
  return async () => {
    await Promise.resolve()
    calls += 1
    if (calls === nth) {
      pin = next
    }
  }
}

describe('a pinned Codex launch whose evidence check is asynchronous', () => {
  beforeEach(() => setupRuntimeHomeTest())
  afterEach(() => {
    pin = undefined
    teardownRuntimeHomeTest()
  })

  it('refuses a home the worktree pin no longer names once the check returns', async () => {
    const service = await createService()
    pin = 'B'
    await expect(
      service.prepareForCodexLaunchAsync(target, {}, { assertHome: movePinDuring(2, 'A') })
    ).rejects.toThrow()
    pin = undefined
    await expect(
      service.prepareForCodexLaunch(target, {}, { assertHome: movePinDuring(1, 'B') })
    ).rejects.toThrow()
  })
})
