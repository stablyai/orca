import { describe, expect, it, vi } from 'vitest'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '#shared/browser/client-hosting/browser-client-automation-protocol'
import {
  BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
  type BrowserClientHostCommandEvent
} from '#shared/browser/client-hosting/browser-client-host-protocol'
import { retireRuntimeBrowserClientPage } from '../../browser/client-pages/browser-client-page-close'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import type { RuntimeKey } from '../../construction/runtime-key'
import { closeClientHostedBrowserPagesForWorktree } from '../../workspaces/removal/worktree-browser-client-page-close'
import { BrowserHostCommandLedger } from '../commands/browser-host-command-ledger'
import { createBrowserHostLeases } from './create-browser-host-leases'

describe('closing a page that is still being restored', () => {
  const setup = async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RuntimeKey is an opaque phantom-branded WeakMap key.
    const key = {} as RuntimeKey
    const pages = getRuntimeBrowserPageRegistry(key)
    const leases = createBrowserHostLeases(
      { key, runtimeId: '00000000-0000-4000-8000-000000000001' },
      () => {}
    )
    const issue = BrowserHostCommandLedger.prototype.issue
    let issues = 0
    // An unfixed loop never yields, so vitest's timer cannot stop it; closing the ledger does.
    const spy = vi.spyOn(BrowserHostCommandLedger.prototype, 'issue').mockImplementation(function (
      this: BrowserHostCommandLedger,
      ...args
    ) {
      issues += 1
      if (issues > 50) {
        this.close()
      }
      return issue.apply(this, args)
    })
    const page = {
      browserPageId: 'page-a',
      workspaceId: 'ws-1',
      browserProfileId: 'default',
      executionHostKey: 'native:runtime-owner:1'
    }
    let connections = 0
    const connect = (pageInventory: Parameters<typeof leases.attach>[0]['pageInventory'] = []) => {
      connections += 1
      const handle = leases.attach({
        browserHostClientId: 'desktop-a',
        connectionId: `conn-${connections}`,
        pairedDeviceId: 'device-a',
        hostCapabilities: [
          'webview',
          BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY,
          BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY
        ],
        pageCommandProtocolVersion: 1,
        pageInventoryProtocolVersion: 1,
        pageReconciliationProtocolVersion: 1,
        leaseReconnectProtocolVersion: 1,
        pageInventory
      })
      const { lease } = handle
      const closes: string[] = []
      const answer = (event: BrowserClientHostCommandEvent) => {
        const { type: _type, command, ...rest } = event
        if (command.type === 'closePage') {
          closes.push(event.browserPageId)
        }
        // A real answer crosses the network, so it needs the event loop to turn.
        setImmediate(() =>
          leases.settleClientPageCommand(lease, {
            ...rest,
            result: {
              status: 'completed',
              ...(command.type === 'navigate' ? { value: command.url } : {})
            }
          })
        )
      }
      const detach = leases.attachCommandDelivery(lease, answer)
      leases.sealClientPageInitializations(lease, false)
      const drop = () => {
        detach()
        handle.disconnect()
      }
      return { lease, closes, drop, release: handle.release }
    }
    const open = (browserPageId: string) =>
      leases.createClientPage({
        ...page,
        browserPageId,
        browserHostClientId: 'desktop-a',
        pairedDeviceId: 'device-a'
      })
    const host = connect()
    const placement = await open('page-a')
    const published = pages.publishClientPage({
      ...page,
      placement,
      pairedDeviceId: 'device-a',
      url: 'https://example.test/',
      loading: false,
      active: true
    })
    const { kind: _kind, ...placed } = placement
    const inventory = {
      ...page,
      ...placed,
      authorityRuntimeId: leases.authorityRuntimeId,
      authorityEpoch: leases.authorityEpoch,
      state: 'outcomeUnknown' as const
    }
    const restore = () =>
      leases.admitClientPageInitialization(host.lease, {
        ...page,
        expected: placement,
        previous: inventory,
        url: 'https://example.test/',
        isCurrent: () => true,
        resolveExecutionHostKey: () => new Promise(() => {}),
        publish: () => {}
      })
    expect(restore()).toBe('queued')
    await new Promise((resolve) => setImmediate(resolve))
    issues = 0
    return {
      key,
      pages,
      leases,
      host,
      published,
      inventory,
      connect,
      open,
      issued: () => issues,
      done: () => spy.mockRestore()
    }
  }
  const turn = async () => {
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
  }

  it('does not retry the close until the computer returns, then closes the page', async () => {
    const t = await setup()
    try {
      t.host.drop()
      await turn()
      const before = t.issued()
      await retireRuntimeBrowserClientPage(
        {
          getRuntimeBrowserPageRegistry: () => t.pages,
          getBrowserHostLeaseRegistry: () => t.leases,
          retireRuntimeOwnedBrowserSessionTab: () => true,
          notifyBrowserPageList: () => {},
          resolveBrowserWorkspace: async (selector) => ({ id: selector })
        },
        t.published
      )
      await turn()
      expect(t.issued() - before).toBe(1)
      const back = t.connect([t.inventory])
      await vi.waitFor(() => {
        expect(back.closes).toEqual(['page-a'])
        expect(t.leases.getPlacement('page-a')).toBeUndefined()
      })
      await expect(t.open('page-a')).resolves.toMatchObject({ kind: 'client' })
      back.release()
    } finally {
      t.done()
    }
  })

  it('sends one close when its workspace is removed, and new pages still open', async () => {
    const t = await setup()
    try {
      closeClientHostedBrowserPagesForWorktree(
        t.key,
        { hostLeases: t.leases, retireRuntimeOwnedBrowserSessionTab: () => true },
        'ws-1'
      )
      await turn()
      expect(t.issued()).toBe(1)
      await vi.waitFor(() => {
        expect(t.host.closes).toEqual(['page-a'])
      })
      await expect(t.open('page-b')).resolves.toMatchObject({ kind: 'client' })
      t.host.release()
    } finally {
      t.done()
    }
  })
})
