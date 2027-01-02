// Pausing or deleting several automations: only the chosen ones, each on its own computer, though ids repeat across computers.
import { beforeEach, expect, it, vi } from 'vitest'
import { AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY } from '#shared/automations/automation-runtime-capabilities'
import type { AutomationOwnerRef } from '#shared/automations/ownership/automation-owner-ref'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { makeAutomation, makeAutomationListRow } from '../automations-page-fixtures'
import type { AutomationsPageActionContext } from '../automations-page-action-context'
import { createAutomationManagementActions } from './automation-management-actions'

type Params = { id: string; updates: { enabled: boolean } }

/** Each computer's automations, by id: whether they are on. */
let saved: Record<'desktop' | 'server', Record<string, boolean>>
/** The reason each refused id gets. */
let refused: Record<string, string>
/** While set, a delete is not acknowledged until it settles. */
let held: Promise<void> | null

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (target: RuntimeClientTarget, method: string, { id, updates }: Params) => {
    const host = saved[target.kind === 'local' ? 'desktop' : 'server']
    if (refused[id]) {
      throw new Error(refused[id])
    }
    if (method === 'automation.delete') {
      await held
      delete host[id]
      return {}
    }
    host[id] = updates.enabled
    return { automation: { id } }
  }
}))

vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  getRuntimeEnvironmentStatus: async () => ({
    capabilities: [AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY]
  })
}))

const desktop: AutomationOwnerRef = { authority: { kind: 'desktop' }, selector: { kind: 'self' } }
const server: AutomationOwnerRef = {
  authority: { kind: 'runtime', environmentId: 'server', pairingRevision: 1 },
  selector: { kind: 'self' }
}
const row = (host: string, id: string, name: string) =>
  makeAutomationListRow({ hostStableKey: host, automation: makeAutomation({ id, name }) })
const onDesktop = row('desktop', 'a-1', 'Backups')
const onServer = row('server', 'a-2', 'Search index')
const notices: (string | null)[] = []

function actions(local: object = { selectedRowKeyRef: { current: null } }) {
  const owned = (owner: AutomationOwnerRef) => ({ owner, selector: owner.selector })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pause, resume and delete read only these parts.
  return createAutomationManagementActions({
    store: {},
    local,
    destination: {
      automationHostTargetFor: () => null,
      automationDispatchContext: {
        capturedOwners: new Map([
          [onDesktop.key, owned(desktop)],
          [onServer.key, owned(server)]
        ]),
        authority: desktop.authority
      },
      reportOwnerAction: (_key: string, notice: { message: string } | null) =>
        notices.push(notice?.message ?? null),
      invalidateRowHost: () => {}
    },
    pageRefresh: { refresh: async () => {} }
  } as unknown as AutomationsPageActionContext)
}

beforeEach(() => {
  held = null
  refused = {}
  notices.length = 0
  saved = { desktop: { 'a-1': true, 'a-2': true }, server: { 'a-1': true, 'a-2': true } }
})

it('deletes and pauses only the chosen automations, on the computer each was listed from', async () => {
  await actions().setAutomationsEnabled([onDesktop, onServer], false)
  expect(saved).toEqual({
    desktop: { 'a-1': false, 'a-2': true },
    server: { 'a-1': true, 'a-2': false }
  })
  await actions().deleteAutomations([onDesktop, onServer])
  expect(saved).toEqual({ desktop: { 'a-2': true }, server: { 'a-1': true } })
})

it('names every automation that could not be changed with its own reason and still changes the others', async () => {
  refused = { 'a-1': 'The server is offline.', 'a-2': 'Update Orca there first.' }
  const free = row('desktop', 'a-3', 'Triage')
  saved.desktop['a-3'] = true
  await actions().deleteAutomations([onDesktop, onServer, free])
  expect(saved.desktop).toEqual({ 'a-1': true, 'a-2': true })
  expect(notices).toEqual([
    'Couldn’t change “Backups”: The server is offline.\nCouldn’t change “Search index”: Update Orca there first.'
  ])
})

it('keeps the automation opened while an earlier delete was pending', async () => {
  const page: { rowKey: string | null; detailOpen: boolean } = {
    rowKey: onServer.key,
    detailOpen: false
  }
  const ref: { current: string | null } = { current: onServer.key }
  let release = () => {}
  held = new Promise<void>((resolve) => {
    release = resolve
  })
  const pending = actions({
    selectedRowKey: onServer.key,
    selectedRowKeyRef: ref,
    selectAutomationId: () => {
      page.rowKey = null
    },
    setIsDetailOpen: (open: boolean) => {
      page.detailOpen = open
    },
    setSelectedAutomationRunPageId: () => {},
    setActivePaneTab: () => {}
  }).deleteAutomations([onServer], false)
  ref.current = onDesktop.key
  page.rowKey = onDesktop.key
  page.detailOpen = true
  release()
  await pending
  expect(page).toEqual({ rowKey: 'row|desktop|a-1', detailOpen: true })
})
