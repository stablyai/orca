import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import {
  DEVICE_STORE_MAX_VALUE_LENGTH,
  encodeDeviceStoreValue
} from '../device-store/device-store-value-codec'
import { splitDraftRowKey } from '../drafts/durable-draft-rows'
import type { PageDeviceStore } from '../mobile-web-shell/bridge/page-storage/page-device-store'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { newAutomationDraft, type AutomationDraft } from './automation-draft'
import type { MobileAutomationRow } from './automation-reply-schema'
import { automationSetupKey, type AutomationTargets } from './automation-target-inventory'

export const TARGETS: AutomationTargets = {
  setups: [
    {
      id: 'setup-1',
      projectId: 'proj-1',
      repoId: 'repo-1',
      hostId: 'local',
      path: '/repo',
      displayName: 'Repo',
      setupState: 'ready',
      label: 'Repo',
      kind: undefined,
      folderUpgradeGitRootPath: undefined
    }
  ],
  workspaces: [],
  coverage: {
    limit: 200,
    totalCount: 0,
    truncated: false,
    hostScope: { hostIds: ['local'], omittedHostIds: [] }
  },
  sshTargets: []
}

export const SETUP_ID = automationSetupKey(TARGETS.setups[0]!)
export const UNTOUCHED: AutomationDraft = { ...newAutomationDraft(), timezone: 'UTC' }

export function makeRpcClient(sendRequest: RpcClient['sendRequest']): RpcClient {
  return {
    sendRequest,
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

export function makeDraft(overrides: Partial<AutomationDraft> = {}): AutomationDraft {
  return {
    ...UNTOUCHED,
    name: 'Nightly check',
    prompt: 'Prompt A',
    agentId: 'claude',
    setupId: SETUP_ID,
    workspaceMode: 'new_per_run',
    ...overrides
  }
}

export function makeRow(
  creationKey: string,
  overrides: Partial<MobileAutomationRow['automation']> = {}
): MobileAutomationRow {
  return {
    automation: {
      id: 'auto-1',
      name: 'Nightly check',
      prompt: 'Prompt B',
      agentId: 'claude',
      projectId: 'proj-1',
      workspaceMode: 'new_per_run',
      workspaceId: null,
      enabled: true,
      timezone: 'UTC',
      rrule: '0 9 * * 1-5',
      dtstart: 1,
      nextRunAt: 2,
      updatedAt: 1,
      baseBranch: null,
      reuseSession: false,
      precheck: null,
      extraAgentArgs: '',
      setupDecision: 'inherit',
      missedRunGraceMinutes: 720,
      runContext: {
        kind: 'workspace-run',
        projectId: 'proj-1',
        hostId: 'local',
        projectHostSetupId: 'setup-1',
        repoId: 'repo-1',
        path: '/repo'
      },
      creationKey,
      ...overrides
    },
    item: { automationId: overrides.id ?? 'auto-1', selector: { kind: 'self' } }
  }
}

export const storeKeyOf = (hostId: string, automationId?: string) =>
  splitDraftRowKey(`${hostId}\0draft:automation::paired:${automationId ?? 'new'}`).storeKey

export function readStringField(record: unknown, key: string): string | undefined {
  if (!record || typeof record !== 'object' || !(key in record)) {
    return undefined
  }
  const value = Object.getOwnPropertyDescriptor(record, key)?.value
  return typeof value === 'string' ? value : undefined
}

export function readObjectField(record: unknown, key: string): unknown {
  if (!record || typeof record !== 'object' || !(key in record)) {
    return undefined
  }
  return Object.getOwnPropertyDescriptor(record, key)?.value
}

type StoreOptions = {
  followOtherPages?: boolean | ((listener: (writing: boolean) => void) => void)
  failReadKey?: string | (() => string | undefined)
}

function createMemoryDeviceStore(
  backing: Map<string, string | null>,
  options: StoreOptions = {}
): PageDeviceStore {
  return {
    available: () => true,
    ...(options.followOtherPages
      ? {
          followOtherPages: (listener) => {
            if (typeof options.followOtherPages === 'function') {
              options.followOtherPages(listener)
            }
            return () => {}
          }
        }
      : {}),
    read: async (bucket, keys) => {
      const failKey =
        typeof options.failReadKey === 'function' ? options.failReadKey() : options.failReadKey
      if (failKey && keys.includes(failKey)) {
        return { status: 'unavailable' }
      }
      return { status: 'ok', values: keys.map((key) => backing.get(`${bucket}:${key}`) ?? null) }
    },
    write: async (bucket, ops) => {
      if (ops.some((op) => op.value !== null && op.value.length > DEVICE_STORE_MAX_VALUE_LENGTH)) {
        return { written: false, refusal: 'too-large' }
      }
      for (const op of ops) {
        if (op.value === null) {
          backing.delete(`${bucket}:${op.key}`)
        } else {
          backing.set(`${bucket}:${op.key}`, op.value)
        }
      }
      return { written: true }
    }
  }
}

export async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

export async function bootSession(backing: Map<string, string | null>, options?: StoreOptions) {
  const [storeMod, durableMod, rowMod, hookMod] = await Promise.all([
    import('../mobile-web-shell/bridge/page-storage/page-device-store'),
    import('../drafts/durable-draft-rows'),
    import('./automation-editor-draft-row'),
    import('./use-automation-create-attempt')
  ])
  storeMod.publishPageDeviceStore(createMemoryDeviceStore(backing, options))
  return {
    flushPendingDraftRow: durableMod.flushPendingDraftRow,
    ...rowMod,
    useAutomationCreateAttempt: hookMod.useAutomationCreateAttempt
  }
}

type ReconcileCall = {
  row: MobileAutomationRow
  initialDraft?: AutomationDraft
  openExisting?: boolean
}

/** Mounts an automation's edit form as it opens on `listed`. */
export async function mountEditForm(editKey: string, listed: AutomationDraft) {
  const { useAutomationEditorDraft } = await import('./use-automation-editor-draft')
  let form!: ReturnType<typeof useAutomationEditorDraft>
  function Harness() {
    form = useAutomationEditorDraft(editKey, () => listed, undefined)
    return null
  }
  let renderer!: ReturnType<typeof create>
  await act(async () => void (renderer = create(createElement(Harness))))
  return { form: () => form, unmount: () => act(async () => renderer.unmount()) }
}

export async function mountAttempt(
  hostId: string,
  backing: Map<string, string | null>,
  initial: { rows: MobileAutomationRow[]; creating: boolean },
  options?: StoreOptions & { preloadEditId?: string; afterPreload?: () => void }
) {
  const session = await bootSession(backing, options)
  const draftKey = (id?: string) => session.automationEditorDraftKey(hostId, undefined, id)
  if (options?.preloadEditId) {
    await session.loadAutomationEditorDraft(draftKey(options.preloadEditId))
    options.afterPreload?.()
  }
  const reconciled: ReconcileCall[] = []
  let api!: ReturnType<typeof session.useAutomationCreateAttempt>
  let state = initial
  function Harness({ rows, creating }: { rows: MobileAutomationRow[]; creating: boolean }) {
    api = session.useAutomationCreateAttempt(
      { rows, isCurrentSnapshot: () => true },
      creating,
      (row, initialDraft, openExisting) => reconciled.push({ row, initialDraft, openExisting }),
      draftKey
    )
    return null
  }
  const renderer = create(createElement(Harness, state))
  await act(async () => {
    await session.loadAutomationEditorDraft(draftKey())
    await flushMicrotasks()
  })
  return {
    session,
    draftKey,
    reconciled,
    api: () => api,
    update: async (next: Partial<{ rows: MobileAutomationRow[]; creating: boolean }>) => {
      state = { ...state, ...next }
      await act(async () => {
        renderer.update(createElement(Harness, state))
        await flushMicrotasks()
      })
    },
    unmount: async () => {
      await act(async () => renderer.unmount())
    }
  }
}

export function seedNewDraft(
  backing: Map<string, string | null>,
  hostId: string,
  fields: Record<string, unknown>
): string {
  const key = storeKeyOf(hostId)
  backing.set(
    `draft:${key}`,
    encodeDeviceStoreValue({
      name: 'Nightly check',
      agentId: 'claude',
      setupId: SETUP_ID,
      ...fields
    })
  )
  return key
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

export function highEntropyText(length: number, seed: number): string {
  let state = seed
  return Array.from({ length }, () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return ALPHABET[(state >>> 0) & 63]!
  }).join('')
}
