import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ipcMain, type WebContents } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { registerRuntimeEnvironmentBrowserClientHostHandler } from '../browser-hosting/runtime-environment-browser-client-host-handler'
import { answerTeammateViewCall, setTeammateViewHost } from './teammate-view-channel'
import { linkTeammateView } from './teammate-view-browser-host'
import { PairedRuntimeBrowserHostLease } from '../../../browser/client-hosts/leases/paired-runtime-browser-host-lease'
import { getPreferredPairedRuntimeConnection } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import { remoteRuntimeOneLinkFor } from '../../../../shared/remote-runtime/control/remote-runtime-one-link'
import { RpcDispatcher } from '../../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../../runtime/rpc/methods/eager-rpc-method-registry'
import {
  rig,
  settleTeammateRig,
  TEAMMATE
} from '../../../bots/team-share/teammate-tabs.test-support'
import { servePagesHeadless } from '../../../bots/team-share/teammate-browser-pages.test-support'
import { setRuntimeBrowserCommandsFactory } from '../../../runtime/browser/installation/runtime-browser-commands-factory'
import { chatTabCommandsSettled } from '../../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { withTeamSharingOn } from '../../../bots/team-share/team-sharing-switch.test-fixture'

withTeamSharingOn()

type WindowContentsRef = Pick<WebContents, 'id'>

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
const windowByContents = vi.hoisted(
  () => new WeakMap<WindowContentsRef, { webContents: WindowContentsRef }>()
)
vi.mock('electron', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel)
  },
  BrowserWindow: {
    fromWebContents: (contents: WindowContentsRef) => windowByContents.get(contents) ?? null
  }
}))

const tempDirs: string[] = []
afterEach(async () => {
  setTeammateViewHost(null)
  setRuntimeBrowserCommandsFactory(null)
  await settleTeammateRig()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function windowEvent(options: { subframe?: boolean } = {}) {
  const mainFrame = { frameToken: randomUUID() }
  const contents = Object.assign(new EventEmitter(), {
    id: Math.floor(Math.random() * 1e6),
    mainFrame,
    getType: () => 'window',
    isDestroyed: () => false,
    isCrashed: () => false
  })
  windowByContents.set(contents, { webContents: contents })
  return {
    sender: contents,
    senderFrame: options.subframe ? { frameToken: randomUUID() } : mainFrame
  }
}

it('routes runtimeEnvironments:prepareBrowserClientHostPlacement on a view selector only from the host window', async () => {
  const r = await rig()
  setTeammateViewHost({
    runtime: r.runtime,
    dispatcher: new RpcDispatcher({ runtime: r.runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
  })
  const selector = `teammate-view:${personWorkspaceKey({ folderWorkspaceId: r.folderId, ...TEAMMATE })}`
  const userDataPath = mkdtempSync(join(tmpdir(), 'view-placement-'))
  tempDirs.push(userDataPath)
  registerRuntimeEnvironmentBrowserClientHostHandler(
    {
      getUserDataPath: () => userDataPath,
      getSettings: () => ({ browserClientHostedRemoteEnabled: false })
    },
    ipcMain
  )
  const prepare = handlers.get('runtimeEnvironments:prepareBrowserClientHostPlacement')!

  await expect(prepare(windowEvent({ subframe: true }), { selector })).rejects.toThrow(
    'unknown_tab_list_person'
  )
  await expect(prepare(windowEvent(), { selector })).resolves.toEqual({ kind: 'server' })
})

it('releases a linked view one-link when its share ends or the view host resets', async () => {
  const r = await rig()
  setTeammateViewHost({
    runtime: r.runtime,
    dispatcher: new RpcDispatcher({ runtime: r.runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
  })
  const selector = `teammate-view:${personWorkspaceKey({ folderWorkspaceId: r.folderId, ...TEAMMATE })}`
  const environment = linkTeammateView(selector, r.runtime.readMachineName())
  const connection = getPreferredPairedRuntimeConnection(environment)
  expect(remoteRuntimeOneLinkFor(connection)).not.toBeNull()

  await r.runtime.bots.update(TEAMMATE.botId, () => ({ shares: [] }))
  expect(remoteRuntimeOneLinkFor(connection)).toBeNull()

  linkTeammateView(selector, r.runtime.readMachineName())
  expect(remoteRuntimeOneLinkFor(connection)).not.toBeNull()
  setTeammateViewHost(null)
  expect(remoteRuntimeOneLinkFor(connection)).toBeNull()
})

it('hosts a page the owner opens while viewing on this computer, over the view, shown to the teammate as open on his computer', async () => {
  servePagesHeadless()
  const r = await rig()
  const mate = await r.subscribe('mate-desk')
  setTeammateViewHost({
    runtime: r.runtime,
    dispatcher: new RpcDispatcher({ runtime: r.runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
  })
  const K = personWorkspaceKey({ folderWorkspaceId: r.folderId, ...TEAMMATE })
  const selector = `teammate-view:${K}`
  const environment = linkTeammateView(selector, r.runtime.readMachineName())
  const commands: string[] = []
  const lease = new PairedRuntimeBrowserHostLease({
    connection: getPreferredPairedRuntimeConnection(environment),
    authorityRuntimeId: r.runtime.getRuntimeId(),
    browserHostClientId: 'owner-view-host',
    hostCapabilities: ['webview', BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY],
    pageCommandProtocolVersion: 1,
    pageInventoryProtocolVersion: 1,
    pageReconciliationProtocolVersion: 1,
    leaseReconnectProtocolVersion: 1,
    getPageInventory: () => [],
    onPageCommand: (event) => {
      commands.push(event.command.type)
      return { status: 'completed' }
    }
  })
  try {
    await lease.start()
    const answer = z.looseObject({ ok: z.boolean(), result: z.unknown().optional() }).parse(
      await answerTeammateViewCall(
        {
          selector,
          method: 'browser.tabCreate',
          params: {
            worktree: `id:${K}`,
            url: 'about:blank',
            placement: { kind: 'client', browserHostClientId: 'owner-view-host' }
          }
        },
        true
      )
    )
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true })
    const page = z.object({ browserPageId: z.string() }).parse(answer.result).browserPageId
    expect(commands).toContain('createPage')
    await chatTabCommandsSettled()
    const Frame = z.looseObject({
      tabs: z.array(z.looseObject({ browserPageId: z.string().optional() }))
    })
    await vi.waitFor(() =>
      expect(Frame.parse(mate.at(-1)).tabs.some((tab) => tab.browserPageId === page)).toBe(true)
    )
    expect(r.runtime['clientHostedBrowserRows'].row(page)?.hostDeviceName).toBe(
      r.runtime.readMachineName()
    )
  } finally {
    await lease.close()
  }
})
