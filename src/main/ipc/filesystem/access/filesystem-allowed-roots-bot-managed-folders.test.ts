import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { getAllowedRoots } from './filesystem-allowed-roots'

describe('getAllowedRoots bot managedFolders boundary', () => {
  it('authorizes absolute local bot managedFolders and ignores relative or non-local entries', async () => {
    const validFolder = resolve('/tmp/orca-bot-managed-valid')
    const store = {
      getRepos: () => [],
      getSettings: () => ({}),
      getBots: () => [
        {
          id: 'bot-local',
          hostId: LOCAL_EXECUTION_HOST_ID,
          managedFolders: [validFolder, 'relative/escape', '']
        },
        {
          id: 'bot-remote',
          hostId: 'runtime:env-1',
          managedFolders: [resolve('/tmp/orca-bot-managed-remote')]
        }
      ]
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double covering only the RuntimeStore methods read by getAllowedRoots
    const roots = await getAllowedRoots(store as unknown as RuntimeStore)
    expect(roots).toContain(validFolder)
    expect(roots).not.toContain(resolve('relative/escape'))
    expect(roots).not.toContain(resolve('/tmp/orca-bot-managed-remote'))
  })
})
