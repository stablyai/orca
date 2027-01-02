// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY } from '#shared/automations/automation-runtime-capabilities'
import {
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../device-store/device-store-value-codec'
import { splitDraftRowKey } from '../drafts/durable-draft-rows'
import type { PageDeviceStore } from '../mobile-web-shell/bridge/page-storage/page-device-store'
import { markRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { newAutomationDraft, type AutomationDraft } from './automation-draft'
import type { MobileAutomationRow } from './automation-reply-schema'
import { automationSetupKey, type AutomationTargets } from './automation-target-inventory'

afterEach(() => {
  vi.useRealTimers()
  vi.resetModules()
})

const TARGETS: AutomationTargets = {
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

const SETUP_ID = automationSetupKey(TARGETS.setups[0]!)
const UNTOUCHED: AutomationDraft = { ...newAutomationDraft(), timezone: 'UTC' }

function makeRpcClient(sendRequest: RpcClient['sendRequest']): RpcClient {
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

function makeDraft(overrides: Partial<AutomationDraft> = {}): AutomationDraft {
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

function makeRow(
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

const storeKeyOf = (hostId: string, automationId?: string) =>
  splitDraftRowKey(`${hostId}\0draft:automation::paired:${automationId ?? 'new'}`).storeKey

function readStringField(record: unknown, key: string): string | undefined {
  if (!record || typeof record !== 'object' || !(key in record)) {
    return undefined
  }
  const value = Object.getOwnPropertyDescriptor(record, key)?.value
  return typeof value === 'string' ? value : undefined
}

function readObjectField(record: unknown, key: string): unknown {
  if (!record || typeof record !== 'object' || !(key in record)) {
    return undefined
  }
  return Object.getOwnPropertyDescriptor(record, key)?.value
}

type StoreOptions = {
  followOtherPages?: boolean
  failReadKey?: string | (() => string | undefined)
}

function createMemoryDeviceStore(
  backing: Map<string, string | null>,
  options: StoreOptions = {}
): PageDeviceStore {
  return {
    available: () => true,
    ...(options.followOtherPages ? { followOtherPages: () => () => {} } : {}),
    read: async (bucket, keys) => {
      const failKey =
        typeof options.failReadKey === 'function' ? options.failReadKey() : options.failReadKey
      if (failKey && keys.includes(failKey)) {
        return { status: 'unavailable' }
      }
      return { status: 'ok', values: keys.map((key) => backing.get(`${bucket}:${key}`) ?? null) }
    },
    write: async (bucket, ops) => {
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

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

async function bootSession(backing: Map<string, string | null>, options?: StoreOptions) {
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

async function mountAttempt(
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

function seedNewDraft(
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

describe('useAutomationCreateAttempt regressions', () => {
  it('STA-44218: preserves Prompt A typed back after a refused create, retried Prompt B lost reply, and app restart', async () => {
    const backing = new Map<string, string | null>()
    const hostId = 'sta-44218-host'
    const promptADraft = makeDraft({ prompt: 'Prompt A' })
    const promptBDraft = makeDraft({ prompt: 'Prompt B' })

    // Session 1: refuse Prompt A, retry with Prompt B (reply lost), type Prompt A back offline.
    const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
    try {
      const formKey = s1.draftKey()
      const saveDraft = (d: AutomationDraft) =>
        s1.session.saveAutomationEditorDraft(formKey, {
          name: d.name,
          prompt: d.prompt,
          agentId: d.agentId,
          setupId: d.setupId
        })
      saveDraft(promptADraft)
      const sentCalls: { prompt?: string; creationKey?: string }[] = []
      await expect(
        s1.api().submit(
          makeRpcClient(async (_m, params): Promise<RpcResponse> => {
            sentCalls.push({
              prompt: readStringField(params, 'prompt'),
              creationKey: readStringField(params, 'creationKey')
            })
            return { id: 'req-1', ok: false, error: { code: 'forbidden', message: 'Not allowed' } }
          }),
          promptADraft,
          UNTOUCHED,
          TARGETS,
          [AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY],
          () => true
        )
      ).rejects.toThrow()

      saveDraft(promptBDraft)
      await expect(
        s1.api().submit(
          makeRpcClient(async (_m, params) => {
            sentCalls.push({
              prompt: readStringField(params, 'prompt'),
              creationKey: readStringField(params, 'creationKey')
            })
            throw markRpcDeliveryUnknown(new Error('Request timed out'))
          }),
          promptBDraft,
          UNTOUCHED,
          TARGETS,
          [AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY],
          () => true
        )
      ).rejects.toThrow()
      expect(sentCalls).toHaveLength(2)
      expect(sentCalls[0]?.prompt).toBe('Prompt A')
      expect(sentCalls[1]?.prompt).toBe('Prompt B')
      expect(sentCalls[1]?.creationKey).toBe(sentCalls[0]?.creationKey)

      saveDraft(promptADraft)
      s1.session.flushPendingDraftRow(formKey)
      await s1.session.loadAutomationEditorDraft(formKey)
    } finally {
      await s1.unmount()
    }

    const formStoreKey = storeKeyOf(hostId)
    const persisted = decodeDeviceStoreValue(backing.get(`draft:${formStoreKey}`)!)
    const persistedSent = readObjectField(persisted, 'sent')
    expect(readStringField(persisted, 'prompt')).toBe('Prompt A')
    expect(readStringField(readObjectField(persistedSent, 'form'), 'prompt')).toBe('Prompt B')
    expect(readStringField(readObjectField(persistedSent, 'firstForm'), 'prompt')).toBe('Prompt A')
    const creationKey = readStringField(persistedSent, 'creationKey') ?? ''
    expect(creationKey).toBeTruthy()

    // Session 2 (cold restart): reconnect with host row holding Prompt B.
    vi.resetModules()
    const s2 = await mountAttempt(hostId, backing, {
      rows: [makeRow(creationKey, { prompt: 'Prompt B' })],
      creating: false
    })
    try {
      expect(s2.session.readAutomationEditorDraft(s2.draftKey())?.prompt).toBe('Prompt A')
      expect(backing.get(`draft:${formStoreKey}`)).toBeTruthy()
      await s2.update({ creating: true })
      expect(s2.reconciled).toHaveLength(1)
      expect(s2.reconciled[0]?.initialDraft?.prompt).toBe('Prompt A')
    } finally {
      await s2.unmount()
    }
  })

  it('STA-44218: preserves edits when first or intermediate send succeeded, and ignores trailing whitespace in retried name', async () => {
    // Subcase A: first send (Prompt A) actually succeeded on host while retry sent Prompt B.
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44218-first-succeeded-host'
      const creationKey = 'key-first-succeeded'
      seedNewDraft(backing, hostId, {
        prompt: 'Prompt B',
        sent: {
          creationKey,
          form: makeDraft({ prompt: 'Prompt B' }),
          firstForm: makeDraft({ prompt: 'Prompt A' }),
          untouched: UNTOUCHED
        }
      })
      const m = await mountAttempt(hostId, backing, {
        rows: [makeRow(creationKey, { prompt: 'Prompt A' })],
        creating: true
      })
      try {
        expect(m.reconciled).toHaveLength(1)
        expect(m.reconciled[0]?.initialDraft?.prompt).toBe('Prompt B')
      } finally {
        await m.unmount()
      }
    }

    // Subcase B: trailing space on retried name must not falsely flip sentEntries back to refused Prompt A.
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44218-trimmed-name-host'
      const creationKey = 'key-trimmed-name'
      seedNewDraft(backing, hostId, {
        prompt: 'Prompt A',
        sent: {
          creationKey,
          form: makeDraft({ name: 'Nightly check ', prompt: 'Prompt B' }),
          firstForm: makeDraft({ name: 'Nightly check', prompt: 'Prompt A' }),
          untouched: UNTOUCHED
        }
      })
      const m = await mountAttempt(hostId, backing, {
        rows: [makeRow(creationKey, { name: 'Nightly check', prompt: 'Prompt B' })],
        creating: true
      })
      try {
        expect(m.reconciled).toHaveLength(1)
        expect(m.reconciled[0]?.initialDraft?.prompt).toBe('Prompt A')
      } finally {
        await m.unmount()
      }
    }

    // Subcase C: multi-field 3-send history A=(N1,P1) undelivered -> B=(N1,P2) saved -> C=(N2,P1) retried -> keeps both N2 and P1 over B.
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44218-intermediate-host'
      const creationKey = 'key-intermediate'
      seedNewDraft(backing, hostId, {
        name: 'Name 2',
        prompt: 'Prompt 1',
        sent: {
          creationKey,
          form: makeDraft({ name: 'Name 1', prompt: 'Prompt 2' }),
          firstForm: makeDraft({ name: 'Name 1', prompt: 'Prompt 1' }),
          untouched: UNTOUCHED
        }
      })
      const m = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        await expect(
          m.api().submit(
            makeRpcClient(async () => {
              throw markRpcDeliveryUnknown(new Error('lost reply'))
            }),
            makeDraft({ name: 'Name 2', prompt: 'Prompt 1' }),
            UNTOUCHED,
            TARGETS,
            [AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY],
            () => true
          )
        ).rejects.toThrow()
        await m.update({ rows: [makeRow(creationKey, { name: 'Name 1', prompt: 'Prompt 2' })] })
        expect(m.reconciled).toHaveLength(1)
        expect(m.reconciled[0]?.initialDraft?.name).toBe('Name 2')
        expect(m.reconciled[0]?.initialDraft?.prompt).toBe('Prompt 1')
      } finally {
        await m.unmount()
      }
    }
  })

  it('preserves post-send edits on same-session retry after a lost reply', async () => {
    const backing = new Map<string, string | null>()
    const hostId = 'same-session-create-host'
    const promptADraft = makeDraft({ prompt: 'Prompt A' })
    const promptBDraft = makeDraft({ prompt: 'Prompt B' })
    const m = await mountAttempt(hostId, backing, { rows: [], creating: true })
    try {
      const formKey = m.draftKey()
      m.session.saveAutomationEditorDraft(formKey, {
        name: promptADraft.name,
        prompt: promptADraft.prompt,
        agentId: promptADraft.agentId,
        setupId: promptADraft.setupId
      })
      let sentKey = ''
      await expect(
        m.api().submit(
          makeRpcClient(async (_m, params) => {
            sentKey = readStringField(params, 'creationKey') ?? ''
            throw markRpcDeliveryUnknown(new Error('lost reply'))
          }),
          promptADraft,
          UNTOUCHED,
          TARGETS,
          [AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY],
          () => true
        )
      ).rejects.toThrow()

      m.api().observeDraft(promptBDraft)
      m.session.saveAutomationEditorDraft(formKey, {
        name: promptBDraft.name,
        prompt: promptBDraft.prompt,
        agentId: promptBDraft.agentId,
        setupId: promptBDraft.setupId
      })
      const savedRow = makeRow(sentKey, { prompt: 'Prompt A' })
      await m.api().submit(
        makeRpcClient(async (): Promise<RpcResponse> => ({
          id: 'req-2',
          ok: true,
          result: { automation: savedRow.automation }
        })),
        promptBDraft,
        UNTOUCHED,
        TARGETS,
        [AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY],
        () => true
      )
      await m.update({ rows: [savedRow] })
      expect(m.reconciled).toHaveLength(1)
      expect(m.reconciled[0]?.initialDraft?.prompt).toBe('Prompt B')
    } finally {
      await m.unmount()
    }
  })

  it('STA-44219: surfaces a conflict instead of overwriting existing unsaved edits and supports dismiss, keep, and replace', async () => {
    const backing = new Map<string, string | null>()
    const hostId = 'sta-44219-host'
    const creationKey = 'key-44219'
    const formStoreKey = seedNewDraft(backing, hostId, {
      prompt: 'Prompt B',
      sent: { creationKey, form: makeDraft({ prompt: 'Prompt A' }), untouched: UNTOUCHED }
    })
    const editStoreKey = storeKeyOf(hostId, 'auto-1')
    backing.set(
      `draft:${editStoreKey}`,
      encodeDeviceStoreValue({ name: 'Renamed locally', prompt: 'Prompt C' })
    )

    const m = await mountAttempt(hostId, backing, {
      rows: [makeRow(creationKey, { prompt: 'Prompt A' })],
      creating: true
    })
    try {
      expect(m.reconciled).toHaveLength(0)
      expect(m.api().conflict?.row.automation.id).toBe('auto-1')
      expect(decodeDeviceStoreValue(backing.get(`draft:${formStoreKey}`)!)).toMatchObject({
        prompt: 'Prompt B'
      })
      expect(decodeDeviceStoreValue(backing.get(`draft:${editStoreKey}`)!)).toMatchObject({
        name: 'Renamed locally',
        prompt: 'Prompt C'
      })

      // Dismissing keeps both drafts untouched and suppresses re-prompting while New stays open.
      await act(async () => {
        m.api().conflict!.dismiss()
        await flushMicrotasks()
      })
      expect(m.api().conflict).toBeNull()

      // Closing and reopening New re-shows the conflict.
      await m.update({ creating: false })
      await m.update({ creating: true })
      expect(m.api().conflict?.row.automation.id).toBe('auto-1')

      // keepExisting opens the existing automation editor without initialDraft and leaves both drafts intact.
      await act(async () => {
        m.api().conflict!.keepExisting()
      })
      await m.update({ creating: false })
      expect(m.reconciled).toHaveLength(1)
      expect(m.reconciled[0]?.openExisting).toBe(true)
      expect(m.reconciled[0]?.initialDraft).toBeUndefined()
      expect(decodeDeviceStoreValue(backing.get(`draft:${formStoreKey}`)!)).toMatchObject({
        prompt: 'Prompt B'
      })

      // Reopening New and choosing replace preserves non-conflicting existing edits (name) while applying Prompt B.
      await m.update({ creating: true })
      expect(m.api().conflict?.row.automation.id).toBe('auto-1')
      await act(async () => {
        m.api().conflict!.replace()
        await flushMicrotasks()
      })
      expect(m.reconciled).toHaveLength(2)
      expect(m.reconciled[1]?.initialDraft?.prompt).toBe('Prompt B')
      expect(m.reconciled[1]?.initialDraft?.name).toBe('Renamed locally')
      expect(backing.get(`draft:${formStoreKey}`)).toBeUndefined()
    } finally {
      await m.unmount()
    }
  })

  it('STA-44219: handles shared-page edits, unreadable Replace/reconcile, non-conflicting merges, coupled conflicts, and text starts', async () => {
    const creationKey = 'key-44219-cases'
    const promptADraft = makeDraft({ prompt: 'Prompt A' })
    const savedRow = makeRow(creationKey, { prompt: 'Prompt A' })

    // Case 1: shared page writes Prompt C after empty load; Replace refuses to settle when storage then turns unreadable.
    {
      const hostId = 'sta-44219-shared-host'
      const backing = new Map<string, string | null>()
      const formStoreKey = seedNewDraft(backing, hostId, {
        prompt: 'Prompt B',
        sent: { creationKey, form: promptADraft, untouched: UNTOUCHED }
      })
      const editStoreKey = storeKeyOf(hostId, 'auto-1')
      let failKey: string | undefined
      const m = await mountAttempt(
        hostId,
        backing,
        { rows: [savedRow], creating: true },
        {
          followOtherPages: true,
          failReadKey: () => failKey,
          preloadEditId: 'auto-1',
          afterPreload: () => {
            backing.set(
              `draft:${editStoreKey}`,
              encodeDeviceStoreValue({ name: 'Other page name', prompt: 'Prompt C' })
            )
          }
        }
      )
      try {
        expect(m.reconciled).toHaveLength(0)
        expect(m.api().conflict?.row.automation.id).toBe('auto-1')
        failKey = editStoreKey
        await act(async () => {
          m.api().conflict!.replace()
          await flushMicrotasks()
        })
        expect(m.reconciled).toHaveLength(0)
        expect(backing.get(`draft:${formStoreKey}`)).toBeTruthy()
        expect(m.api().conflict).toBeNull()
      } finally {
        await m.unmount()
      }
    }

    // Case 2: unreadable edit draft row refuses to overwrite or discard New.
    vi.resetModules()
    {
      const hostId = 'sta-44219-unreadable-host'
      const backing = new Map<string, string | null>()
      const formStoreKey = seedNewDraft(backing, hostId, {
        prompt: 'Prompt B',
        sent: { creationKey, form: promptADraft, untouched: UNTOUCHED }
      })
      const m = await mountAttempt(
        hostId,
        backing,
        { rows: [savedRow], creating: true },
        { failReadKey: storeKeyOf(hostId, 'auto-1') }
      )
      try {
        expect(m.reconciled).toHaveLength(0)
        expect(backing.get(`draft:${formStoreKey}`)).toBeTruthy()
      } finally {
        await m.unmount()
      }
    }

    // Case 3: non-conflicting existing edit (name) merges cleanly with New edit (prompt).
    vi.resetModules()
    {
      const hostId = 'sta-44219-merge-host'
      const backing = new Map<string, string | null>()
      seedNewDraft(backing, hostId, {
        prompt: 'Prompt B',
        sent: { creationKey, form: promptADraft, untouched: UNTOUCHED }
      })
      backing.set(
        `draft:${storeKeyOf(hostId, 'auto-1')}`,
        encodeDeviceStoreValue({ name: 'Renamed locally' })
      )
      const m = await mountAttempt(hostId, backing, { rows: [savedRow], creating: true })
      try {
        expect(m.reconciled).toHaveLength(1)
        expect(m.reconciled[0]?.initialDraft?.name).toBe('Renamed locally')
        expect(m.reconciled[0]?.initialDraft?.prompt).toBe('Prompt B')
      } finally {
        await m.unmount()
      }
    }

    // Case 4: coupled target/setup fields conflict and clear stale targetEdited on replace.
    vi.resetModules()
    {
      const hostId = 'sta-44219-coupled-host'
      const backing = new Map<string, string | null>()
      seedNewDraft(backing, hostId, {
        prompt: 'Prompt A',
        setupDecision: 'run',
        setupTrustHash: 'trust-hash-1',
        sent: { creationKey, form: promptADraft, untouched: UNTOUCHED }
      })
      backing.set(
        `draft:${storeKeyOf(hostId, 'auto-1')}`,
        encodeDeviceStoreValue({ name: 'Keep name', setupId: 'other-setup', targetEdited: true })
      )
      const m = await mountAttempt(hostId, backing, { rows: [savedRow], creating: true })
      try {
        expect(m.reconciled).toHaveLength(0)
        expect(m.api().conflict?.row.automation.id).toBe('auto-1')
        await act(async () => {
          m.api().conflict!.replace()
          await flushMicrotasks()
        })
        expect(m.reconciled).toHaveLength(1)
        expect(m.reconciled[0]?.initialDraft?.name).toBe('Keep name')
        expect(m.reconciled[0]?.initialDraft?.setupId).toBe(SETUP_ID)
        expect(m.reconciled[0]?.initialDraft?.setupDecision).toBe('run')
        expect(m.reconciled[0]?.initialDraft?.targetEdited).toBeUndefined()
      } finally {
        await m.unmount()
      }
    }

    // Case 5: useAutomationEditorDraft keeps baseline text start for initialDraft fields without stored marks.
    vi.resetModules()
    {
      const hostId = 'sta-44219-text-starts-host'
      const session = await bootSession(new Map<string, string | null>())
      const { useAutomationEditorDraft } = await import('./use-automation-editor-draft')
      const editKey = session.automationEditorDraftKey(hostId, undefined, 'auto-1')
      let formApi!: ReturnType<typeof useAutomationEditorDraft>
      function Harness() {
        formApi = useAutomationEditorDraft(
          editKey,
          () => makeDraft({ prompt: 'Prompt A' }),
          makeDraft({ prompt: 'Prompt B' })
        )
        return null
      }
      let renderer!: ReturnType<typeof create>
      try {
        await act(async () => {
          renderer = create(createElement(Harness))
          await flushMicrotasks()
        })
        await act(async () => {
          formApi.rebase(makeDraft({ prompt: 'Prompt C' }))
          await flushMicrotasks()
        })
        expect(formApi.draft.prompt).toBe('Prompt B')
        expect(formApi.savedTextChanged('prompt')).toBe(true)
      } finally {
        await act(async () => renderer.unmount())
      }
    }
  })
})
