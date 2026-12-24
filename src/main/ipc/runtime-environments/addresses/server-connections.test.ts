import { afterEach, expect, it, vi } from 'vitest'
import {
  bindPairedTeammateView,
  clearPairedTeammateViews
} from '../../../../shared/remote-runtime/pairing/paired-teammate-views'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import {
  requestConnections,
  sharedControlConnections
} from '../connections/runtime-environment-connection-caches'
import { redialServer, serverIsBusy } from './server-connections'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => '' },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn(), removeAllListeners: vi.fn() }
}))

afterEach(() => {
  sharedControlConnections.clear()
  requestConnections.clear()
  clearPairedTeammateViews()
})

function openConnections(environmentId: string, ready: boolean) {
  const control = {
    pending: 0,
    isReady: () => ready,
    getDiagnostics: () => ({ pendingRequestCount: control.pending }),
    socketGeneration: { peek: () => 1 },
    reconnectNow: vi.fn()
  }
  const requests = { pending: false, hasPendingRequests: () => requests.pending, close: vi.fn() }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: moving a server uses only these members.
  sharedControlConnections.set(environmentId, { connection: control } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: moving a server uses only these members.
  requestConnections.set(environmentId, { connection: requests } as never)
  return { control, requests }
}

it('moves a view of a teammate’s workspace along with the server it is on', () => {
  const view = personWorkspaceKey({ accountId: 'a', botId: 'b', folderWorkspaceId: 'f' })
  bindPairedTeammateView(view, 'server')
  openConnections('server', true)
  const { control, requests } = openConnections(teammateViewOwner(view), true)
  control.pending = 1
  expect(serverIsBusy('server')).toBe(true)

  control.pending = 0
  expect(serverIsBusy('server')).toBe(false)
  redialServer('server', { answer: null, moved: true, working: true, lost: false })
  expect(control.reconnectNow.mock.calls).toEqual([[{ replaceReady: true }]])
  expect(requests.close).toHaveBeenCalledOnce()
})

it('lets a request already sent finish unless its address is known to be dead', () => {
  const { requests } = openConnections('server', false)
  requests.pending = true
  expect(serverIsBusy('server')).toBe(false)
  redialServer('server', { answer: null, moved: true, working: false, lost: false })
  expect(requests.close).not.toHaveBeenCalled()
  // New requests open a connection to the new address.
  expect(requestConnections.has('server')).toBe(false)

  const dead = openConnections('server', false).requests
  dead.pending = true
  redialServer('server', { answer: null, moved: true, working: false, lost: true })
  expect(dead.close).toHaveBeenCalledOnce()
})
