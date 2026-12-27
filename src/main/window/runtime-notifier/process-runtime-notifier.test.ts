import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  projectIdentityOf,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { WindowOwnershipService } from '../../runtime/window-ownership/window-ownership'
import {
  appWindowByKey,
  registerAppWindow,
  resetAppWindowRegistryForTests
} from '../app-window-registry'
import { ensureProcessRuntimeNotifier } from './process-runtime-notifier'

vi.mock('electron', () => ({ ipcMain: {}, BrowserWindow: {} }))

const WORKSPACE = 'repo::/work/app'
const place = { hostId: 'local', workspaceKey: WORKSPACE } as const

it("sends a move's sleep notices to the owner and to a window with only a pulled-out tab", async () => {
  onTestFinished(resetAppWindowRegistryForTests)
  const keyByWindow = new Map<unknown, string>()
  for (const [index, [windowKey, kind]] of (
    [
      ['main', 'main'],
      ['win-app', 'workspace'],
      ['win-tab', 'tab'],
      ['win-other', 'workspace']
    ] as const
  ).entries()) {
    const webContents = Object.assign(new EventEmitter(), {
      id: index + 1,
      isDestroyed: () => false
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry reads only these window members.
    const window = Object.assign(new EventEmitter(), {
      webContents,
      isDestroyed: () => false
    }) as unknown as BrowserWindow
    registerAppWindow(window, { kind, restore: 'none', windowKey })
    keyByWindow.set(window, windowKey)
  }
  const windowOwnership = new WindowOwnershipService({
    catalog: {
      getMembershipInput: () => ({ rows: [] }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set([projectIdentityOf('local', 'repo')]),
        existingFolderWorkspaces: new Set()
      }),
      hasProject: () => true,
      findWorkspaceRow: () => ({ exists: true, isArchived: false }),
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null
    }
  })
  const view = { activeWorkspace: place, activeRepoId: null }
  await windowOwnership.beginRestore(
    Promise.resolve([
      {
        windowKey: 'win-app',
        kind: 'workspace',
        payload: { v: 1, claims: [{ kind: 'workspace', ...place }], view }
      },
      {
        windowKey: 'win-tab',
        kind: 'tab',
        payload: { v: 1, claims: [{ kind: 'group', ...place, groupId: 'group-notes' }], view }
      }
    ])
  )
  const setNotifier = vi.fn<OrcaRuntimeService['setNotifier']>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this notice reads only these runtime members.
  const runtime = {
    windowOwnership,
    setNotifier,
    onClientEvent: () => () => {},
    resolveWorkspaceIdentity: (key: string) => workspaceIdentityOf('local', key)
  } as unknown as OrcaRuntimeService
  const sentTo: (string | undefined)[] = []
  ensureProcessRuntimeNotifier(runtime, {
    replySource: { on: vi.fn(), removeListener: vi.fn() },
    windowByKey: (key) => appWindowByKey(key)?.window ?? null,
    windowById: () => null,
    fallbackFullWindow: () => null,
    sendToWindow: (window) => {
      sentTo.push(keyByWindow.get(window))
      return true
    },
    sendToAllFull: () => false,
    raiseWindow: () => {}
  })

  setNotifier.mock.calls[0]?.[0]?.workspaceSleepChanged?.({
    worktreeId: WORKSPACE,
    phase: 'started',
    projectMovePauseId: 'move-1'
  })

  expect(sentTo.toSorted()).toEqual(['win-app', 'win-tab'])
})
