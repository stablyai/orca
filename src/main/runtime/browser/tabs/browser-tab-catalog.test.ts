// A teammate's page is filed under their own workspace in a shared agent's Home; the desktop's tab
// catalog checks and lists it as the Home callers name, and lists each person only their own pages.
import { describe, expect, it } from 'vitest'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { RuntimeBrowserPageRegistry } from '../client-pages/runtime-browser-page-registry'
import { RuntimeBrowserTabCatalog } from './browser-tab-catalog'

const HOME = 'folder:home-1'
const OTHER = 'folder:other-1'
const K = personWorkspaceKey({ folderWorkspaceId: 'home-1', botId: 'bot-1', accountId: 'usr_mate' })

function catalogWithPages() {
  const registry = new RuntimeBrowserPageRegistry()
  registry.setHolderLookup((id) => (id === 'mates-page' ? 'teammate:bot-1:usr_mate' : null))
  for (const [browserPageId, device] of [
    ['owners-page', 'owner-desk'],
    ['mates-page', 'mate-desk']
  ] as const) {
    registry.publishClientPage({
      browserPageId,
      workspaceId: HOME,
      browserProfileId: 'default',
      executionHostKey: 'local',
      placement: {
        kind: 'client',
        browserHostClientId: `${device}-host`,
        browserHostGeneration: 1,
        pageHostGeneration: 1
      },
      pairedDeviceId: device,
      url: 'about:blank',
      loading: false,
      active: true
    })
  }
  const catalog = new RuntimeBrowserTabCatalog(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: client-page checks and listing read only these; no engine.
    {
      getAgentBrowserBridge: () => null,
      resolveBrowserWorkspace: async (selector: string) => ({ id: selector.slice('id:'.length) }),
      getRuntimeBrowserPageRegistry: () => registry
    } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: never called without an engine.
    { requireAgentBrowserBridge: () => null } as never
  )
  return { registry, catalog }
}

describe('RuntimeBrowserTabCatalog', () => {
  it('finds a teammate’s page in the Home they name, and lists it there under the Home', async () => {
    const { registry, catalog } = catalogWithPages()
    const mates = registry.getPage('mates-page')!
    expect(mates.workspaceId).toBe(K)

    await expect(catalog.assertClientPageWorkspace(mates, `id:${HOME}`)).resolves.toBeUndefined()
    await expect(catalog.assertClientPageWorkspace(mates, `id:${OTHER}`)).rejects.toThrow()
    const listed = catalog.listLogicalBrowserTabs(HOME, registry.pagesNamed(mates, HOME))
    expect(listed.map((tab) => [tab.browserPageId, tab.worktreeId])).toEqual([['mates-page', HOME]])
  })

  it('lists the owner’s pages as before: the workspace named, never across workspaces', () => {
    const { registry } = catalogWithPages()
    const owners = registry.getPage('owners-page')!
    const ids = (pages: readonly { browserPageId: string }[]) =>
      pages.map((page) => page.browserPageId)

    expect(ids(registry.pagesNamed(owners, HOME))).toEqual(['owners-page'])
    expect(ids(registry.pagesNamed(owners, undefined))).toEqual(['owners-page'])
    expect(ids(registry.pagesNamed(owners, OTHER))).toEqual([])
    // A teammate's page named in another workspace is not found there either.
    expect(ids(registry.pagesNamed(registry.getPage('mates-page'), OTHER))).toEqual([])
  })
})
