import type { RuntimeKey } from '../../construction/runtime-key'
import { RuntimeBrowserPageLists } from './runtime-browser-page-lists'
import { redactBrowserMetadata } from '#shared/browser/browser-metadata-redaction'
import { redactExtensionClientPageMetadata } from '#shared/browser/client-hosting/browser-client-page-metadata-protocol'
import {
  tabListOfPty,
  toWireWorkspaceId,
  windowOwns
} from '../../session-tabs/person/person-workspace-target'
import {
  sameRuntimeBrowserPlacement,
  type RuntimeBrowserClientPlacement
} from '#shared/browser/client-hosting/runtime-browser-placement'
import type { TeammateTabListKey } from '../../../bots/team-share/teammate-rules'
import type {
  RuntimeBrowserClientPage,
  RuntimeBrowserClientPageInput,
  RuntimeBrowserPageMetadata,
  RuntimeBrowserPageUpdate
} from './runtime-browser-client-page'
import {
  AgentPageUse,
  personPickWaits,
  type BrowserPagePicker,
  type PersonPick
} from '../../../browser/agent-browser/session-routing/person-pick-hold'

const DEFAULT_MAX_RUNTIME_BROWSER_PAGES = 256
const MAX_IDENTITY_LENGTH = 256

export type { RuntimeBrowserClientPage } from './runtime-browser-client-page'

export class RuntimeBrowserPageRegistry {
  private readonly pages = new Map<string, RuntimeBrowserClientPage>()
  private readonly lists = new RuntimeBrowserPageLists(this.pages)
  private globalActivePageId: string | null = null
  // A person's pick per workspace, waiting for the agent's page to go idle.
  private readonly heldPersonPicks = new Map<string, string>()
  private readonly personPicks = new Map<string, PersonPick>()
  /** Agent commands on client pages; a person's pick waits while the routed page is in use. */
  readonly agentUse = new AgentPageUse()
  private readonly maxPages: number
  private onRetired?: (page: RuntimeBrowserClientPage) => void
  private holderOf: (browserPageId: string) => TeammateTabListKey | null = () => null

  constructor(options: { maxPages?: number } = {}) {
    this.maxPages = options.maxPages ?? DEFAULT_MAX_RUNTIME_BROWSER_PAGES
    if (!Number.isInteger(this.maxPages) || this.maxPages < 1) {
      throw new Error('browser_runtime_page_limit_invalid')
    }
  }

  setRetirementListener(listener: (page: RuntimeBrowserClientPage) => void): void {
    this.onRetired = listener
  }

  /** Whose a page is as it is published: the teammate whose own workspace opened it, or none. */
  setHolderLookup(holderOf: (browserPageId: string) => TeammateTabListKey | null): void {
    this.holderOf = holderOf
  }

  /** The teammate's list holding a page, published or not (an adoption asks before it publishes). */
  heldBy(browserPageId: string): TeammateTabListKey | null {
    return this.holderOf(browserPageId)
  }

  /** Where page `id` published in workspace `workspaceId` is filed: its teammate's own one there. */
  workspaceOfPage(id: string, workspaceId: string): string {
    return tabListOfPty({ worktreeId: workspaceId, holder: this.holderOf(id) ?? undefined })
  }

  /** Omitting the picker publishes as asked, as restores and adoptions do. */
  publishClientPage(
    input: RuntimeBrowserClientPageInput,
    picker?: BrowserPagePicker
  ): RuntimeBrowserClientPage {
    assertIdentity(input.browserPageId)
    assertIdentity(input.workspaceId)
    assertIdentity(input.browserProfileId)
    assertIdentity(input.executionHostKey)
    if (this.pages.has(input.browserPageId)) {
      throw new Error('browser_page_replacement_requires_retirement')
    }
    if (this.pages.size >= this.maxPages) {
      throw new Error('browser_runtime_page_capacity')
    }
    const workspaceId = this.workspaceOfPage(input.browserPageId, input.workspaceId)
    const held =
      input.active &&
      picker === 'person' &&
      this.personPickWaitsIn(workspaceId, input.browserPageId)
    const active = input.active && !held
    if (active) {
      this.deactivateWorkspace(workspaceId)
    }
    const page = freezePage({
      ...input,
      workspaceId,
      active,
      placement: Object.freeze({ ...input.placement }),
      title: input.title ?? 'Browser',
      canGoBack: input.canGoBack ?? false,
      canGoForward: input.canGoForward ?? false,
      metadataRevision: input.metadataRevision ?? 0
    })
    this.pages.set(page.browserPageId, page)
    this.lists.add(page)
    if (input.active && picker === 'person') {
      this.notePersonPick(page)
    }
    if (held) {
      this.heldPersonPicks.set(page.workspaceId, page.browserPageId)
    } else if (active && picker !== undefined) {
      this.picked(page, picker)
    }
    if (page.active && windowOwns(workspaceId)) {
      this.globalActivePageId = page.browserPageId
    }
    return page
  }

  updatePage(
    browserPageId: string,
    placement: RuntimeBrowserClientPlacement,
    update: RuntimeBrowserPageUpdate
  ): RuntimeBrowserClientPage {
    const current = this.requireExactPage(browserPageId, placement)
    const next = freezePage({ ...current, ...update, placement: current.placement })
    this.pages.set(browserPageId, next)
    return next
  }

  updatePageMetadata(
    browserPageId: string,
    placement: RuntimeBrowserClientPlacement,
    update: Omit<RuntimeBrowserPageMetadata, 'metadataRevision'> & { revision: number }
  ): boolean {
    const current = this.requireExactPage(browserPageId, placement)
    if (!Number.isSafeInteger(update.revision) || update.revision < 1) {
      throw new Error('browser_page_metadata_revision_invalid')
    }
    if (update.revision <= current.metadataRevision) {
      return false
    }
    const { revision, ...metadata } = update
    this.pages.set(
      browserPageId,
      freezePage({
        ...current,
        ...metadata,
        metadataRevision: revision,
        placement: current.placement
      })
    )
    return true
  }

  activatePage(
    browserPageId: string,
    placement: RuntimeBrowserClientPlacement,
    picker: BrowserPagePicker
  ): RuntimeBrowserClientPage {
    const current = this.requireExactPage(browserPageId, placement)
    if (picker === 'person') {
      this.notePersonPick(current)
    }
    if (picker === 'person' && this.personPickWaitsIn(current.workspaceId, browserPageId)) {
      this.heldPersonPicks.set(current.workspaceId, browserPageId)
      return current
    }
    const next = this.select(current, windowOwns(current.workspaceId))
    this.picked(next, picker)
    return next
  }

  personPick(workspaceId: string): PersonPick | undefined {
    return this.personPicks.get(workspaceId)
  }

  private notePersonPick(page: RuntimeBrowserClientPage): void {
    this.personPicks.set(page.workspaceId, { pageId: page.browserPageId, at: Date.now() })
  }

  private picked(page: RuntimeBrowserClientPage, picker: BrowserPagePicker): void {
    // A newer pick than the held one, by the agent or the person.
    this.heldPersonPicks.delete(page.workspaceId)
    if (picker === 'agent') {
      // Mark the new page now, or a person's pick before the agent's next command would take it.
      this.agentUse.begin(page.browserPageId)()
    }
  }

  /** Every list keeps its own selection, a teammate's own workspace's too (as a paired computer's
   *  server does); only a window's page is the global one unscoped commands follow. */
  private select(page: RuntimeBrowserClientPage, takesGlobal: boolean): RuntimeBrowserClientPage {
    this.deactivateWorkspace(page.workspaceId)
    const next = freezePage({ ...page, active: true, placement: page.placement })
    this.pages.set(page.browserPageId, next)
    this.globalActivePageId = takesGlobal ? page.browserPageId : this.globalActivePageId
    return next
  }

  private personPickWaitsIn(workspaceId: string, pickedPageId: string): boolean {
    const routed = this.lists.read(workspaceId).find((page) => page.active)
    return personPickWaits(routed?.browserPageId ?? null, pickedPageId, this.agentUse.isUsing)
  }

  private applyHeldPersonPicks(workspaceId?: string): void {
    if (workspaceId !== undefined && !this.heldPersonPicks.has(workspaceId)) {
      return
    }
    for (const [heldWorkspaceId, browserPageId] of this.heldPersonPicks) {
      if (
        (workspaceId === undefined || heldWorkspaceId === workspaceId) &&
        !this.personPickWaitsIn(heldWorkspaceId, browserPageId)
      ) {
        this.heldPersonPicks.delete(heldWorkspaceId)
        const page = this.pages.get(browserPageId)
        const global = this.globalActivePageId ? this.pages.get(this.globalActivePageId) : undefined
        if (page) {
          // A late pick takes the global selection only while nothing newer has moved it elsewhere.
          this.select(page, global?.workspaceId === heldWorkspaceId)
        }
      }
    }
  }

  retirePage(browserPageId: string, placement: RuntimeBrowserClientPlacement): boolean {
    const current = this.pages.get(browserPageId)
    if (!current || !sameRuntimeBrowserPlacement(current.placement, placement)) {
      return false
    }
    this.pages.delete(browserPageId)
    this.lists.remove(current)
    this.agentUse.forget(browserPageId)
    if (this.heldPersonPicks.get(current.workspaceId) === browserPageId) {
      this.heldPersonPicks.delete(current.workspaceId)
    }
    this.onRetired?.(current)
    if (this.globalActivePageId === browserPageId) {
      this.globalActivePageId = null
    }
    return true
  }

  replaceClientPagePlacement(
    browserPageId: string,
    expected: RuntimeBrowserClientPlacement,
    placement: RuntimeBrowserClientPlacement,
    /** The route key the replacing host was actually placed under; keys do not survive a restart. */
    executionHostKey?: string,
    browserProfileId?: string
  ): RuntimeBrowserClientPage {
    const current = this.requireExactPage(browserPageId, expected)
    if (executionHostKey !== undefined) {
      assertIdentity(executionHostKey)
    }
    if (browserProfileId !== undefined) {
      assertIdentity(browserProfileId)
    }
    // Replacement hosts count revisions from zero; old high-water would suppress their first publishes.
    const next = freezePage({
      ...current,
      ...(executionHostKey === undefined ? {} : { executionHostKey }),
      ...(browserProfileId === undefined ? {} : { browserProfileId }),
      metadataRevision: 0,
      placement: Object.freeze({ ...placement })
    })
    this.pages.set(browserPageId, next)
    return next
  }

  getPage(browserPageId: string): RuntimeBrowserClientPage | undefined {
    return this.pages.get(browserPageId)
  }

  /** The pages one workspace's tab list holds (a teammate's own workspace's are theirs), or with
   *  none named, every page a window may show. The only way to list pages for a caller or act on
   *  them by index. */
  pagesOf(workspaceId?: string): readonly RuntimeBrowserClientPage[] {
    const pages = this.everyPage(workspaceId)
    return workspaceId === undefined ? pages.filter((page) => windowOwns(page.workspaceId)) : pages
  }

  /** The list a command naming `named` in `workspaceId` reads: its teammate's own, if in that Home. */
  pagesNamed(named: RuntimeBrowserClientPage | undefined, workspaceId: string | undefined) {
    const own = named && !windowOwns(named.workspaceId) ? named.workspaceId : undefined
    const home = own && toWireWorkspaceId(own)
    return this.pagesOf(own && (workspaceId ?? home) === home ? own : workspaceId)
  }

  /** Every page record, whoever's list holds it: only for keeping the records themselves
   *  (persistence, retirement, a desktop's reconnect inventory), never to list or act for a caller. */
  everyPage(workspaceId?: string): readonly RuntimeBrowserClientPage[] {
    this.applyHeldPersonPicks(workspaceId)
    if (workspaceId !== undefined) {
      return this.lists.read(workspaceId)
    }
    return [...this.pages.values()].map((page) => {
      const active = page.browserPageId === this.globalActivePageId
      return page.active === active
        ? page
        : freezePage({ ...page, active, placement: page.placement })
    })
  }

  deactivateGlobal(): void {
    this.globalActivePageId = null
  }

  /** An engine tab took the selection; unscoped creates and switches move only the global pick. */
  yieldSelection(workspaceId: string | undefined): void {
    this.deactivateGlobal()
    if (workspaceId !== undefined) {
      // A newer pick than the held one, by the agent or the person.
      this.heldPersonPicks.delete(workspaceId)
      this.deactivateWorkspace(workspaceId)
    }
  }

  deactivateWorkspace(workspaceId: string): void {
    for (const [browserPageId, page] of this.pages) {
      if (page.workspaceId === workspaceId && page.active) {
        this.pages.set(
          browserPageId,
          freezePage({ ...page, active: false, placement: page.placement })
        )
      }
    }
    const globalPage = this.globalActivePageId ? this.pages.get(this.globalActivePageId) : undefined
    if (globalPage?.workspaceId === workspaceId) {
      this.globalActivePageId = null
    }
  }

  private requireExactPage(
    browserPageId: string,
    placement: RuntimeBrowserClientPlacement
  ): RuntimeBrowserClientPage {
    const page = this.pages.get(browserPageId)
    if (!page || !sameRuntimeBrowserPlacement(page.placement, placement)) {
      throw new Error('browser_page_placement_stale')
    }
    return page
  }
}

const registries = new WeakMap<RuntimeKey, RuntimeBrowserPageRegistry>()

export function getRuntimeBrowserPageRegistry(runtime: RuntimeKey): RuntimeBrowserPageRegistry {
  let registry = registries.get(runtime)
  if (!registry) {
    registry = new RuntimeBrowserPageRegistry()
    registries.set(runtime, registry)
  }
  return registry
}

const freezePage = (page: RuntimeBrowserClientPage): RuntimeBrowserClientPage =>
  Object.freeze(redactBrowserMetadata(redactExtensionClientPageMetadata(page)))

function assertIdentity(value: string): void {
  if (typeof value !== 'string' || value.length < 1 || value.length > MAX_IDENTITY_LENGTH) {
    throw new Error('browser_runtime_page_identity_invalid')
  }
}
