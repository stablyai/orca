import { resolve, win32 } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { getAllowedRoots } from './filesystem-allowed-roots'
import { clearApprovedUncHostsForTest } from './unc-host-approval'

describe('getAllowedRoots bot managedFolders boundary', () => {
  afterEach(() => {
    clearApprovedUncHostsForTest()
    vi.doUnmock('node:path')
    vi.resetModules()
  })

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

  it('invalidates cached allowed roots when the bots store domain is written', async () => {
    const initialFolder = resolve('/tmp/orca-bot-managed-initial')
    const addedFolder = resolve('/tmp/orca-bot-managed-added')
    let managedFolders = [initialFolder]
    const listeners = new Set<(dirtyDomains?: readonly string[]) => void>()
    const settings = {}
    const store = {
      getRepos: () => [],
      getSettings: () => settings,
      getBots: () => [
        {
          id: 'bot-local',
          hostId: LOCAL_EXECUTION_HOST_ID,
          managedFolders
        }
      ],
      onStateWritten: (cb: (dirtyDomains?: readonly string[]) => void) => {
        listeners.add(cb)
        return () => {
          listeners.delete(cb)
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double covering only the RuntimeStore methods read by getAllowedRoots
    const runtimeStore = store as unknown as RuntimeStore

    const first = await getAllowedRoots(runtimeStore)
    expect(first).toContain(initialFolder)
    expect(first).not.toContain(addedFolder)

    managedFolders = [addedFolder]
    for (const listener of listeners) {
      listener(['bots'])
    }

    const refreshed = await getAllowedRoots(runtimeStore)
    expect(refreshed).toContain(addedFolder)
    expect(refreshed).not.toContain(initialFolder)
  })

  it('invalidates cached allowed roots when a UNC host is approved for the session without rewriting bots', async () => {
    vi.resetModules()
    vi.doMock('node:path', () => ({ ...win32, default: win32 }))

    const { getAllowedRoots: getWinAllowedRoots } = await import('./filesystem-allowed-roots')
    const {
      approveUncHostForSession: approveWinUncHost,
      clearApprovedUncHostsForTest: clearWinUncHosts
    } = await import('./unc-host-approval')

    try {
      clearWinUncHosts()
      const uncFolder = '\\\\fileserver.corp\\team\\docs'
      const settings = {}
      const store = {
        getRepos: () => [],
        getSettings: () => settings,
        getBots: () => [
          {
            id: 'bot-local',
            hostId: LOCAL_EXECUTION_HOST_ID,
            managedFolders: [uncFolder]
          }
        ],
        onStateWritten: () => () => {}
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double covering only the RuntimeStore methods read by getAllowedRoots
      const runtimeStore = store as unknown as RuntimeStore

      const beforeApproval = await getWinAllowedRoots(runtimeStore)
      expect(beforeApproval).not.toContain(uncFolder)

      approveWinUncHost('fileserver.corp')

      const afterApproval = await getWinAllowedRoots(runtimeStore)
      expect(afterApproval).toContain(uncFolder)
    } finally {
      clearWinUncHosts()
    }
  })
})
