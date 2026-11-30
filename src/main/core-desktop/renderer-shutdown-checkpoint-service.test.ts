import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { Store } from '../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../persistence/persistence-test-harness'
import { getDefaultWorkspaceSession } from '../../shared/orca-profiles/constants'
import {
  createLocalOrcaProfile,
  ensureActiveOrcaProfile,
  setActiveOrcaProfile
} from '../orca-profiles/profile-index-store'
import { createRendererShutdownCheckpointService } from './renderer-shutdown-checkpoint-service'

let directory = ''
let store: Store

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-checkpoint-profile-'))
  installFakeAppEnvironment({ getPath: () => directory })
  const active = ensureActiveOrcaProfile(directory)
  store = createSqliteTestStore(Store, {
    dataFile: active.dataFile,
    profileId: active.profile.id
  })
})

afterEach(async () => {
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

describe('checkpoint profile ownership', () => {
  it('admits the live outgoing profile while the committed index already names its destination', async () => {
    const destination = createLocalOrcaProfile({ name: 'B' }, directory).profile.id
    setActiveOrcaProfile(destination, directory)
    const checkpoint = createRendererShutdownCheckpointService(store)
    const result = checkpoint.stage({
      activeOrcaProfileId: 'local-default',
      sessions: [
        {
          state: {
            ...getDefaultWorkspaceSession(),
            browserUrlHistory: [
              {
                url: 'https://outgoing.test',
                normalizedUrl: 'https://outgoing.test',
                title: 'Outgoing',
                lastVisitedAt: 1,
                visitCount: 1
              }
            ]
          }
        }
      ],
      ui: { sidebarWidth: 371 }
    })
    expect(result.staged).toEqual({ ok: true })
    expect(await result.durable).toEqual({ ok: true })
    expect(store.getUI().sidebarWidth).toBe(371)
    expect(store.getWorkspaceSession().browserUrlHistory?.[0]?.url).toBe('https://outgoing.test')
  })
})
