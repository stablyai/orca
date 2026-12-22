// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import { summarizeAutomationRunUsage } from '../../../../../shared/automations/history/automation-usage-summary'
import type { AutomationHostFilter } from '../../../../../shared/automations/ownership/automation-host-filter'
import type { AutomationOwnerRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import {
  hostStableKey,
  toStableCatalogRef
} from '../../../../../shared/automations/ownership/automation-owner-key'
import { makeAutomation, makeBot, makeBotAutomation, makeRun } from '../automations-page-fixtures'
import type {
  AutomationHostCacheEntry,
  AutomationHostRow
} from '../hosts/automation-host-cache-types'
import type {
  AutomationHostCatalog,
  AutomationHostCatalogEntry
} from '../hosts/automation-host-catalog-types'
import {
  foldDesktopHostFilter,
  resolveAutomationHostFilter
} from '../hosts/automation-host-filter-resolution'
import { resolveAutomationHostListRows } from '../hosts/automation-host-list-rows'
import type * as OwnerActionModule from '../hosts/automation-owner-action-runner'
import { createAutomationAtDestination } from '../hosts/automation-owner-action-runner'
import type * as DispatchModule from '../hosts/automation-row-action-dispatch'
import {
  dispatchAutomationReread,
  dispatchAutomationUpdate
} from '../hosts/automation-row-action-dispatch'
import { automationListRowKey } from '../listing/automation-list-row-identity'
import {
  EMPTY_AUTOMATION_LIST_FILTER,
  type AutomationListFilter
} from '../listing/automation-list-view'
import { useAutomationListSearch } from '../listing/use-automation-list-search'
import type { AutomationsPageListState } from '../listing/use-automations-page-list-state'
import { useAutomationsPageLocalState } from '../use-automations-page-local-state'
import type { AutomationsPageStoreState } from '../use-automations-page-store-state'
import { saveBotAutomation } from './automation-bot-save'
import { saveOrcaAutomation } from './automation-orca-save'
import type { AutomationSaveContext } from './automation-save-context'
import { useAutomationsPageDestinationState } from './use-automations-page-destination-state'

vi.mock('../hosts/automation-owner-action-runner', async (importOriginal) => ({
  ...(await importOriginal<typeof OwnerActionModule>()),
  createAutomationAtDestination: vi.fn()
}))
vi.mock('../hosts/automation-row-action-dispatch', async (importOriginal) => ({
  ...(await importOriginal<typeof DispatchModule>()),
  dispatchAutomationReread: vi.fn(),
  dispatchAutomationUpdate: vi.fn(),
  dispatchAutomationDelete: vi.fn(async () => ({ ok: true, value: undefined }))
}))

type Host = AutomationHostCatalogEntry & { owner: AutomationOwnerRef }

function host(owner: AutomationOwnerRef, label: string): Host {
  const stableRef = toStableCatalogRef(owner)
  return {
    stableRef,
    stableKey: hostStableKey(stableRef),
    owner,
    label,
    authorityLabel: label,
    kind: owner.selector.kind,
    catalogState: 'authoritative',
    authorityHealth: 'fresh',
    executionHealth: 'connected',
    querySupport: 'scoped'
  }
}
const desktop = host(
  { authority: { kind: 'desktop' }, selector: { kind: 'self' } },
  'This computer'
)
const server = host(
  {
    authority: { kind: 'runtime', environmentId: 'env-1', pairingRevision: 1 },
    selector: { kind: 'self' }
  },
  'Build server'
)
const devbox = host(
  {
    authority: { kind: 'desktop' },
    selector: { kind: 'ssh', targetId: 'devbox', targetGeneration: 1 }
  },
  'devbox'
)
const entries = [desktop, server, devbox]
const catalog: AutomationHostCatalog = {
  entries,
  byStableKey: new Map(entries.map((entry) => [entry.stableKey, entry])),
  hydration: {
    runtimeCatalogSettled: true,
    desktopSshHydrated: true,
    runtimeSshHydratedByEnvironmentId: new Map([['env-1', true]]),
    savedRuntimeEnvironmentIds: new Set(['env-1']),
    orphanSettledAuthorityKeys: new Set(),
    unavailableAuthorityKeys: new Set()
  }
}
const setScope = (filter: AutomationHostFilter): void =>
  useAppStore.setState({ automationHostFilter: filter })

const repo = { id: 'repo-1', path: '/work/app', displayName: 'app' }
const serverRepo = { ...repo, executionHostId: 'runtime:env-1' }
const devboxRepo = { ...repo, connectionId: 'devbox' }
const setup = { projectId: 'project-1', repoId: repo.id, path: repo.path, setupState: 'ready' }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the save and destination hooks read.
const store = {
  repos: [repo, serverRepo],
  worktreesByRepo: {},
  activeWorktreeId: null,
  runtimeEnvironments: [{ id: 'env-1', pairingRevision: 1 }],
  projectHostSetups: [
    { ...setup, id: 'setup-1', hostId: 'local' },
    { ...setup, id: 'setup-2', hostId: 'runtime:env-1' },
    { ...setup, id: 'setup-3', hostId: 'ssh:devbox' }
  ],
  fetchRuntimeEnvironmentRepos: async () => undefined,
  defaultAgent: 'claude',
  setSelectedId: () => undefined
} as unknown as AutomationsPageStoreState

type HostRow = { on: Host; row: AutomationHostRow }

function hostRow(
  automation: Automation,
  on: Host,
  usageSummary: AutomationHostRow['usageSummary'] = null
): HostRow {
  const { owner } = on
  return {
    on,
    row: {
      automation,
      owner,
      authority: owner.authority,
      selector: owner.selector,
      usageSummary,
      usageKnown: true
    }
  }
}

/** The page's own catalog rows, under the saved single-host scope as it is now. */
function catalogView(hostRows: readonly HostRow[], alias: string | null) {
  const resolution = resolveAutomationHostFilter({
    filter: foldDesktopHostFilter(useAppStore.getState().automationHostFilter, alias),
    catalog
  })
  const cached = (stableKey: string): AutomationHostCacheEntry => ({
    data: hostRows.filter(({ on }) => on.stableKey === stableKey).map(({ row }) => row),
    fetchedAt: 1,
    attempt: 0,
    requestGeneration: 1,
    catalogGeneration: 1,
    request: null,
    error: null,
    orphanCount: 0
  })
  return { resolution, rows: resolveAutomationHostListRows({ catalog, resolution, entry: cached }) }
}

function renderPage(hostRows: readonly HostRow[] = [], alias: string | null = null) {
  return renderHook(() => {
    const local = useAutomationsPageLocalState(store)
    const { resolution, rows } = catalogView(hostRows, alias)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the save and destination hooks read.
    const list = {
      visibleRows: rows.rows,
      capturedAutomationOwners: rows.capturedOwners,
      hostCatalog: {
        entries,
        catalog,
        resolution,
        desktopAliasEnvironmentId: alias,
        selectHost: setScope,
        notifyAuthorityChange: () => undefined
      }
    } as unknown as AutomationsPageListState
    const destination = useAutomationsPageDestinationState({ store, local, list })
    return { local, destination, list }
  })
}
type Page = ReturnType<typeof renderPage>['result']

function saveContext(
  page: Page,
  destinationForm: object = {},
  syncPreferences: () => void = () => {}
): AutomationSaveContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the save reads.
  return {
    store,
    ...page.current,
    setup: {},
    destinationForm: {
      dialogRepos: [repo],
      editHostEntries: entries,
      editHostResolution: { status: 'choice-required', reason: 'unselected' },
      automationDialogTarget: { kind: 'local' },
      editingDestination: null,
      ...destinationForm
    },
    pageRefresh: {
      refresh: async () => undefined,
      hydratePersistedUIState: async () => syncPreferences()
    }
  } as unknown as AutomationSaveContext
}

/** The ids the list shows once the hosts answer with `hostRows`, under its scope, filters and search. */
function listed(page: Page, hostRows: readonly HostRow[], alias: string | null = null): string[] {
  const { rows } = catalogView(hostRows, alias).rows
  const { result } = renderHook(() =>
    useAutomationListSearch({
      listSearchQuery: page.current.local.listSearchQuery,
      listFilter: page.current.local.listFilter,
      rows,
      externalAutomationEntries: [],
      repoMap: new Map(),
      selectedRowKey: null,
      selectedExternalKey: null,
      selectAutomationRow: () => {},
      selectExternalKey: () => {}
    })
  )
  return result.current.filteredRows.map((row) => row.automation.id)
}

function filterTo(page: Page, filter: Partial<AutomationListFilter>, search = ''): void {
  act(() => {
    page.current.local.setListFilter({ ...EMPTY_AUTOMATION_LIST_FILTER, ...filter })
    page.current.local.setListSearchQuery(search)
  })
}
const time = { hour: 9, minute: 0, now: 1, surface: 'terminal' as const }

async function createOn(
  page: Page,
  on: typeof desktop | typeof server,
  saved: Automation,
  syncPreferences?: () => void
): Promise<void> {
  vi.mocked(createAutomationAtDestination).mockResolvedValue({ status: 'ok', value: saved })
  act(() => page.current.local.setCreateOpen(true))
  act(() => page.current.destination.createDestination.control.onSelect(on.stableKey))
  act(() =>
    page.current.local.setDraft((draft) => ({
      ...draft,
      name: saved.name,
      prompt: saved.prompt,
      projectId: repo.id,
      workspaceId: 'wt-1'
    }))
  )
  const form = { dialogRepos: [on === server ? serverRepo : repo] }
  await act(() => saveOrcaAutomation(saveContext(page, form, syncPreferences), time))
  expect(createAutomationAtDestination).toHaveBeenCalledOnce()
}

/** Saves an edit of `source`, listed on this computer: onto `to`, or only a new name when null. */
async function edit(page: Page, source: Automation, to: Host | null): Promise<void> {
  vi.mocked(dispatchAutomationReread).mockResolvedValue({ ok: true, value: source })
  act(() => {
    const { local } = page.current
    const draft = {
      ...local.draft,
      name: source.name,
      prompt: source.prompt,
      projectId: repo.id,
      workspaceId: 'wt-1'
    }
    local.setEditingAutomationId(source.id)
    local.setEditingRowKey(automationListRowKey(desktop.stableKey, source.id))
    local.setTargetEdited(to !== null)
    local.setDraftAtOpen(draft)
    local.setDraft(to ? draft : { ...draft, name: 'Renamed' })
  })
  const destination = to && {
    status: 'ready' as const,
    authority: to.owner.authority,
    destination: { selector: to.owner.selector },
    entry: to
  }
  const form = destination
    ? {
        dialogRepos: [to === server ? serverRepo : devboxRepo],
        editHostResolution: destination,
        editingDestination: { projectId: repo.id, destination }
      }
    : {}
  await act(() => saveOrcaAutomation(saveContext(page, form), time))
}

beforeEach(() => {
  vi.clearAllMocks()
  setScope({ kind: 'all' })
})
afterEach(cleanup)

it('starts a new automation on the one host the list is filtered to', () => {
  const { result: page } = renderPage()
  filterTo(page, { hostStableKeys: [server.stableKey] })
  act(() => page.current.local.setCreateOpen(true))
  expect(page.current.destination.createDestination.control.resolution).toMatchObject({
    status: 'ready',
    entry: { stableKey: server.stableKey }
  })
})

it('leaves the host choice open when the list is filtered to several hosts', () => {
  const { result: page } = renderPage()
  filterTo(page, { hostStableKeys: [server.stableKey, desktop.stableKey] })
  act(() => page.current.local.setCreateOpen(true))
  expect(page.current.destination.createDestination.control.resolution.status).toBe(
    'choice-required'
  )
})

it('lists an automation created on a host the filter leaves out', async () => {
  const { result: page } = renderPage()
  const saved = makeAutomation({ id: 'created' })
  filterTo(page, { hostStableKeys: [server.stableKey] }, 'release')
  await createOn(page, desktop, saved)
  expect(listed(page, [hostRow(saved, desktop)])).toEqual(['created'])
  expect(page.current.local.listFilter.hostStableKeys).toEqual([
    server.stableKey,
    desktop.stableKey
  ])
})

it('lists a new automation when the preference sync brings back a scope to another host', async () => {
  const { result: page } = renderPage()
  const saved = makeAutomation({ id: 'created' })
  await createOn(page, server, saved, () => setScope({ kind: 'host', host: desktop.stableRef }))
  expect(listed(page, [hostRow(saved, server)])).toEqual(['created'])
})

it('keeps a saved scope that names the new host through its desktop alias', async () => {
  const scope = { kind: 'host' as const, host: desktop.stableRef }
  setScope(scope)
  const { result: page } = renderPage([], 'env-1')
  const saved = makeAutomation({ id: 'created' })
  await createOn(page, server, saved)
  expect(useAppStore.getState().automationHostFilter).toEqual(scope)
  expect(listed(page, [hostRow(saved, server)], 'env-1')).toEqual(['created'])
})

it("lists a bot's new automation when other filters exclude it, keeping the host filter", async () => {
  const { result: page } = renderPage()
  const saved = makeBotAutomation({}, { id: 'bot-created' })
  vi.mocked(createAutomationAtDestination).mockResolvedValue({ status: 'ok', value: saved })
  filterTo(page, {
    status: 'paused',
    lastRun: 'failed',
    agentIds: ['codex'],
    hostStableKeys: [desktop.stableKey]
  })
  act(() =>
    page.current.local.setDraft((draft) => ({
      ...draft,
      botHostId: makeBot().hostId,
      prompt: saved.prompt
    }))
  )
  await act(() => saveBotAutomation(saveContext(page), saved.bot!, time))
  expect(listed(page, [hostRow(saved, desktop)])).toEqual(['bot-created'])
  expect(page.current.local.listFilter).toEqual({
    ...EMPTY_AUTOMATION_LIST_FILTER,
    hostStableKeys: [desktop.stableKey]
  })
})

it('lists an automation moved to a server the filter leaves out', async () => {
  const source = makeAutomation({ id: 'source' })
  const moved = makeAutomation({ id: 'moved' })
  const { result: page } = renderPage([hostRow(source, desktop)])
  vi.mocked(createAutomationAtDestination).mockResolvedValue({ status: 'ok', value: moved })
  filterTo(page, { hostStableKeys: [desktop.stableKey] })
  await edit(page, source, server)
  expect(listed(page, [hostRow(moved, server)])).toEqual(['moved'])
})

it('only adds the host when an update to an SSH host still matches the other filters', async () => {
  const source = makeAutomation({ id: 'source', lastRunAt: 5 })
  const usage = summarizeAutomationRunUsage([makeRun({ status: 'completed' })])
  const { result: page } = renderPage([hostRow(source, desktop, usage)])
  vi.mocked(dispatchAutomationUpdate).mockResolvedValue({ ok: true, value: source })
  const filter: AutomationListFilter = {
    status: 'enabled',
    lastRun: 'succeeded',
    agentIds: ['claude'],
    bot: null
  }
  filterTo(page, { ...filter, hostStableKeys: [desktop.stableKey] })
  await edit(page, source, devbox)
  expect(page.current.local.listFilter).toEqual({
    ...filter,
    hostStableKeys: [desktop.stableKey, devbox.stableKey]
  })
  expect(listed(page, [hostRow(source, devbox, usage)])).toEqual(['source'])
})

it('keeps the filters and search when an edited automation stays on its host', async () => {
  const source = makeAutomation({ id: 'source' })
  const { result: page } = renderPage([hostRow(source, desktop)])
  vi.mocked(dispatchAutomationUpdate).mockResolvedValue({ ok: true, value: source })
  filterTo(page, { agentIds: ['codex'], hostStableKeys: [server.stableKey] }, 'release')
  const before = page.current.local.listFilter
  await edit(page, source, null)
  expect(dispatchAutomationUpdate).toHaveBeenCalledOnce()
  expect(page.current.local.listFilter).toBe(before)
  expect(page.current.local.listSearchQuery).toBe('release')
})
