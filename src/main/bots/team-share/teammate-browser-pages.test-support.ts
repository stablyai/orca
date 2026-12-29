// A shared agent's Home as its browser pages are served and placed for the tests: a headless host,
// with or without its own engine, and the computer that hosts a page answering its create at once.
import { vi } from 'vitest'
import { z } from 'zod'
import type { RuntimeBrowserClientPage } from '../../runtime/browser/client-pages/runtime-browser-client-page'
import { retainRuntimeBrowserClientPageRecord } from '../../runtime/browser/client-pages/runtime-browser-client-page-release'
import { getRuntimeBrowserPageRegistry } from '../../runtime/browser/client-pages/runtime-browser-page-registry'
import {
  browserUnavailableError,
  setRuntimeBrowserCommandsFactory
} from '../../runtime/browser/installation/runtime-browser-commands-factory'
import { orcadClientPageCommand } from '../../orcad/browser-providers/orcad-client-page-commands'
import type { rig } from './teammate-tabs.test-support'

export type Rig = Awaited<ReturnType<typeof rig>>

/** Pages as a headless host serves them (orcad's client-page commands, no engine of its own). Set
 *  before the runtime starts, which reads it once. */
export function servePagesHeadless() {
  const refuse = (): never => {
    throw browserUnavailableError()
  }
  setRuntimeBrowserCommandsFactory(
    (host) =>
      new Proxy(Object.create(null), {
        get: (_target, property) =>
          typeof property !== 'string' || property === 'then'
            ? undefined
            : (orcadClientPageCommand(host, property, refuse, () => false) ?? refuse)
      }),
    { headless: true, clientHostingWithoutEngine: true }
  )
}

/** Pages as a headless host with its own engine serves them: the owner's two engine tabs in the Home,
 *  the first selected. Returns the engine's selected tab, read live. */
const EngineTarget = z.looseObject({ index: z.number().optional(), page: z.string().optional() })
export function servePagesWithEngine(home: () => string): () => string {
  const tabs = ['owner-engine-0', 'owner-engine-1']
  let selected = tabs[0]!
  const row = (browserPageId: string, index: number) => ({
    browserPageId,
    index,
    url: 'about:blank',
    title: '',
    active: browserPageId === selected,
    loadError: null,
    certificateFailure: null,
    worktreeId: home(),
    profileId: 'default',
    profileLabel: 'Default'
  })
  const engine: Record<string, (params: { index?: number; page?: string }) => unknown> = {
    browserTabList: () => ({ tabs: tabs.map(row) }),
    browserTabCurrent: () => ({ tab: row(selected, tabs.indexOf(selected)) }),
    browserTabSwitch: ({ index, page }) => {
      const next = page ?? tabs[index ?? -1]
      if (!next || !tabs.includes(next)) {
        throw browserUnavailableError()
      }
      selected = next
      return { switched: tabs.indexOf(next), browserPageId: next }
    }
  }
  setRuntimeBrowserCommandsFactory(
    (host) =>
      new Proxy(Object.create(null), {
        get: (_target, property) => {
          if (typeof property !== 'string' || property === 'then') {
            return undefined
          }
          const forward = (args: unknown[], name: string = property) => {
            const command = engine[name]
            if (!command) {
              throw browserUnavailableError()
            }
            return command(EngineTarget.parse(args[0] ?? {}))
          }
          return (
            orcadClientPageCommand(host, property, forward, () => true) ??
            ((...args: unknown[]) => forward(args))
          )
        }
      }),
    { headless: true }
  )
  return () => selected
}

/** The computer that hosts a page answers its create at once, as a paired desktop does. */
export function hostPagesOnTheCallersComputer(r: Rig) {
  const leases = r.runtime.parts.browser.hostLeases
  vi.spyOn(leases, 'createClientPage').mockImplementation(async (input) => {
    const placement = {
      kind: 'client' as const,
      browserHostClientId: input.browserHostClientId,
      browserHostGeneration: 1,
      pageHostGeneration: 1
    }
    input.committed?.(placement)
    return placement
  })
}

/** The computer that hosts a page goes away; its record stays. */
export function losePageHost({ runtime }: Rig, page: RuntimeBrowserClientPage): void {
  retainRuntimeBrowserClientPageRecord(
    getRuntimeBrowserPageRegistry(runtime),
    page.browserPageId,
    page.placement,
    (kept) => runtime.parts.browser.notifyBrowserPageList(kept)
  )
}

export const openPage = async (r: Rig, deviceId: string) =>
  z.object({ browserPageId: z.string() }).parse(
    await r.call(deviceId, 'browser.tabCreate', {
      worktree: `id:${r.workspace}`,
      url: 'about:blank',
      placement: { kind: 'client', browserHostClientId: `${deviceId}-host` }
    })
  ).browserPageId
/** All the owner has in the Home, byte for byte: their devices' lists, the host's list with its
 *  version and exit proofs, the owner's devices' picks, and the page pageless commands go to. */
export async function ownersSide(r: Rig): Promise<string> {
  const picks = r.runtime.parts.tabs.clientSessionTabSelections.serialize()
  return JSON.stringify({
    view: await r.ownerView(),
    hostList: r.runtime.parts.tabs.mobileSessionTabsByWorktree.get(r.workspace) ?? null,
    picks: Object.entries(picks).filter(([device]) => device.startsWith('owner-')),
    page: getRuntimeBrowserPageRegistry(r.runtime)
      .everyPage(r.workspace)
      .find((page) => page.active)?.browserPageId
  })
}
