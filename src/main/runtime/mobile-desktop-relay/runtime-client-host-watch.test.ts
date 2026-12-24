// A paired desktop/web client's live relay link is cut once its WSL host is hidden or removed, so
// the per-call ownership shortcut never outlives the host it vouches for.
import { describe, expect, it, vi } from 'vitest'
import type { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import type { MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { linkKey, type RelayLink } from './mobile-desktop-relay-link'
import { RelayedAccessRefusal, relayRefusalCode } from './relayed-access-refusal'
import { RuntimeClientHostWatch } from './runtime-client-host-watch'
import type { DelegatedPhoneGrantCache } from './delegated-phone-grant-cache'

function rig() {
  const own = new Set(['wsl'])
  const list = { unreadable: false }
  let statusChanged: () => void = () => {}
  let catalogChanged: () => void = () => {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only these members.
  const hosts = {
    isOwnWslHost: async (environmentId: string) => {
      if (list.unreadable) {
        throw new Error('EBUSY')
      }
      return own.has(environmentId)
    },
    onStatusChanged: (listener: () => void) => {
      statusChanged = listener
      return () => {}
    },
    onCatalogChanged: (listener: () => void) => {
      catalogChanged = listener
      return () => {}
    }
  } as unknown as MobileDesktopRelayHosts
  const links = new Map<string, RelayLink>()
  const open = (connectionId: string, runtime: boolean) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only the phone and server of a link.
    const link = {
      environmentId: 'wsl',
      phone: { connectionId, ...(runtime ? { delegatedScope: 'runtime' } : {}) }
    } as unknown as RelayLink
    links.set(linkKey(connectionId, 'wsl'), link)
    return link
  }
  const end = vi.fn((link: RelayLink, _error: RemoteRuntimeClientError) => {
    links.delete(linkKey(link.phone.connectionId, link.environmentId))
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this watch never syncs grants.
  const watch = new RuntimeClientHostWatch({ hosts }, links, {} as DelegatedPhoneGrantCache, end)
  return {
    own,
    list,
    links,
    open,
    end,
    watch,
    statusChanged: () => statusChanged(),
    catalogChanged: () => catalogChanged()
  }
}

describe('RuntimeClientHostWatch', () => {
  it.each(['statusChanged', 'catalogChanged'] as const)(
    'cuts a client’s link when its host stops being an own WSL host (%s), and leaves phones',
    async (event) => {
      const r = rig()
      const client = r.open('client', true)
      r.open('phone', false)
      await expect(r.watch.owns('wsl', 'client')).resolves.toBe(true)

      r.own.delete('wsl')
      // While the link lives the shortcut still answers; the next event cuts it.
      await expect(r.watch.owns('wsl', 'client')).resolves.toBe(true)
      r[event]()
      await vi.waitFor(() =>
        expect(r.end).toHaveBeenCalledWith(client, expect.any(RelayedAccessRefusal))
      )
      expect(r.end).toHaveBeenCalledTimes(1)
      expect(r.links.has(linkKey('phone', 'wsl'))).toBe(true)
      // With the link gone, admission reads the host list again and refuses.
      await expect(r.watch.owns('wsl', 'client')).resolves.toBe(false)
    }
  )

  it('cuts a client’s link retryably while the host list can’t be read', async () => {
    const r = rig()
    r.open('client', true)
    r.list.unreadable = true
    r.catalogChanged()
    await vi.waitFor(() => expect(r.end).toHaveBeenCalledTimes(1))
    expect(relayRefusalCode(r.end.mock.calls[0]![1], 'terminal.multiplex')).toBe(
      'remote_runtime_unavailable'
    )
  })

  it('keeps a client’s link while its host is still its own', async () => {
    const r = rig()
    r.open('client', true)
    r.statusChanged()
    r.catalogChanged()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(r.end).not.toHaveBeenCalled()
  })
})
