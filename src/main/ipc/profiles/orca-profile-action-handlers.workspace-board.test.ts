import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { IpcMainInvokeEvent } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaAccountService } from '../../orca-profiles/orca-account-service'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type * as ProfileStoragePaths from '../../orca-profiles/profile-storage-paths'

const paths = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => paths.userData },
  ipcMain: { handle: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false }
}))
// The real profile-state initializer runs; isolate its filesystem writes.
vi.mock('../../orca-profiles/profile-storage-paths', async (importActual) => ({
  ...(await importActual<typeof ProfileStoragePaths>()),
  getProfileUserDataPath: () => paths.userData
}))
vi.mock('../../orca-profiles/managed-policy/managed-policy-state', () => ({
  isSignInRequiredByManagedPolicy: () => false
}))

import { loadOrCreateProfileIndex } from '../../orca-profiles/profile-index-store'
import { registerOrcaProfileActionHandlers } from './orca-profile-action-handlers'
import { readPersistedState } from '../../persistence/persistence-test-harness'
import { getOrcaProfileDataFile } from '../../orca-profiles/profile-storage-paths'

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

function register(creator: Partial<GlobalSettings>): Map<string, Handler> {
  const handlers = new Map<string, Handler>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read only getSettings.
  const store = { getSettings: () => creator } as unknown as Store
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createCloudLinked is the only member the cloud-linked handler calls.
  const account = {
    createCloudLinked: async (_args: unknown, initialize: (profileId: string) => Promise<void>) => {
      await initialize('created-cloud')
      return { status: 'created' }
    }
  } as unknown as OrcaAccountService
  const registrar: IpcHandleRegistrar = {
    handle: (channel, handler) => {
      handlers.set(channel, handler)
    }
  }
  registerOrcaProfileActionHandlers(store, account, {}, registrar)
  return handlers
}

function localProfileId(): string {
  const { profiles, activeProfileId } = loadOrCreateProfileIndex(paths.userData)
  const local = profiles.find((profile) => profile.id !== activeProfileId)
  if (!local) {
    throw new Error('Missing created profile')
  }
  return local.id
}

function savedAvailability(profileId: string): boolean | undefined {
  return readPersistedState(getOrcaProfileDataFile(profileId, paths.userData), profileId).settings
    .workspaceBoardAvailable
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the create handlers ignore the event.
const EVENT = {} as IpcMainInvokeEvent

describe('profiles created over IPC inherit the creator’s Workspace board', () => {
  beforeEach(() => {
    installFakeAppEnvironment({ getPath: () => paths.userData })
    paths.userData = mkdtempSync(join(tmpdir(), 'orca-profile-ipc-board-'))
  })

  afterEach(() => {
    rmSync(paths.userData, { recursive: true, force: true })
  })

  it('keeps the board for profiles an existing person creates, locally or cloud-linked', async () => {
    const handlers = register({ workspaceBoardAvailable: true })
    await handlers.get('orcaProfiles:createLocal')!(EVENT)
    await handlers.get('orcaProfiles:createCloudLinked')!(EVENT, {})
    expect(savedAvailability(localProfileId())).toBe(true)
    expect(savedAvailability('created-cloud')).toBe(true)
  })

  it('keeps the board when the creator predates the stamp (fail-open)', async () => {
    const handlers = register({})
    await handlers.get('orcaProfiles:createLocal')!(EVENT)
    expect(savedAvailability(localProfileId())).toBe(true)
  })

  it('leaves profiles a new person creates without the board', async () => {
    const handlers = register({ workspaceBoardAvailable: false })
    await handlers.get('orcaProfiles:createLocal')!(EVENT)
    await handlers.get('orcaProfiles:createCloudLinked')!(EVENT, {})
    expect(savedAvailability(localProfileId())).toBe(false)
    expect(savedAvailability('created-cloud')).toBe(false)
  })
})
