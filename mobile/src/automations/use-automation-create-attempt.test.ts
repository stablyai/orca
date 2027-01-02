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
    item: {
      automationId: overrides.id ?? 'auto-1',
      selector: { kind: 'self' }
    }
  }
}

function storeKeyOf(hostId: string, automationId?: string): string {
  return splitDraftRowKey(`${hostId}\0draft:automation::paired:${automationId ?? 'new'}`).storeKey
}

function createMemoryDeviceStore(
  backing: Map<string, string | null>,
  options: { followOtherPages?: boolean; failReadKey?: string } = {}
): PageDeviceStore {
  return {
    available: () => true,
    ...(options.followOtherPages ? { followOtherPages: () => () => {} } : {}),
    read: async (bucket, keys) => {
      if (options.failReadKey && keys.includes(options.failReadKey)) {
        return { status: 'unavailable' }
      }
      return {
        status: 'ok',
        values: keys.map((key) => backing.get(`${bucket}:${key}`) ?? null)
      }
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

async function bootSession(
  backing: Map<string, string | null>,
  options?: { followOtherPages?: boolean; failReadKey?: string }
) {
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

type ReconcileCall = {
  row: MobileAutomationRow
  initialDraft?: AutomationDraft
  openExisting?: boolean
}

describe('useAutomationCreateAttempt regressions', () => {
  it('STA-44218: preserves Prompt A typed back after a refused create, retried Prompt B lost reply, and app restart', async () => {
    const backing = new Map<string, string | null>()
    const hostId = 'sta-44218-host'

    // Session 1: refuse Prompt A, retry with Prompt B (reply lost), type Prompt A back offline.
    {
      const session = await bootSession(backing)
      const draftKey = (id?: string) => session.automationEditorDraftKey(hostId, undefined, id)
      const formKey = draftKey()
      const promptADraft = makeDraft({ prompt: 'Prompt A' })
      const promptBDraft = makeDraft({ prompt: 'Prompt B' })
      let attemptApi!: ReturnType<typeof session.useAutomationCreateAttempt>

      function Harness() {
        attemptApi = session.useAutomationCreateAttempt(
          { rows: [], isCurrentSnapshot: () => true },
          true,
          () => {},
          draftKey
        )
        return null
      }

      const renderer = create(createElement(Harness))
      try {
        await act(async () => {
          await session.loadAutomationEditorDraft(formKey)
        })
        session.saveAutomationEditorDraft(formKey, {
          name: promptADraft.name,
          prompt: promptADraft.prompt,
          agentId: promptADraft.agentId,
          setupId: promptADraft.setupId
        })
        const sentCalls: { prompt?: string; creationKey?: string }[] = []
        const refusingClient = makeRpcClient(async (_method, params): Promise<RpcResponse> => {
          sentCalls.push({
            prompt: readStringField(params, 'prompt'),
            creationKey: readStringField(params, 'creationKey')
          })
          return { id: 'req-1', ok: false, error: { code: 'forbidden', message: 'Not allowed' } }
        })
        await expect(
          attemptApi.submit(
            refusingClient,
            promptADraft,
            UNTOUCHED,
            TARGETS,
            [AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY],
            () => true
          )
        ).rejects.toThrow()

        // Change to Prompt B and retry -> host saves Prompt B, reply is lost.
        session.saveAutomationEditorDraft(formKey, {
          name: promptBDraft.name,
          prompt: promptBDraft.prompt,
          agentId: promptBDraft.agentId,
          setupId: promptBDraft.setupId
        })
        const lostReplyClient = makeRpcClient(async (_method, params) => {
          sentCalls.push({
            prompt: readStringField(params, 'prompt'),
            creationKey: readStringField(params, 'creationKey')
          })
          throw markRpcDeliveryUnknown(new Error('Request timed out'))
        })
        await expect(
          attemptApi.submit(
            lostReplyClient,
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

        // While offline, type Prompt A back and flush to storage.
        session.saveAutomationEditorDraft(formKey, {
          name: promptADraft.name,
          prompt: promptADraft.prompt,
          agentId: promptADraft.agentId,
          setupId: promptADraft.setupId
        })
        session.flushPendingDraftRow(formKey)
        await session.loadAutomationEditorDraft(formKey)
      } finally {
        await act(async () => renderer.unmount())
      }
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
    {
      const session = await bootSession(backing)
      const draftKey = (id?: string) => session.automationEditorDraftKey(hostId, undefined, id)
      const formKey = draftKey()
      const savedRow = makeRow(creationKey, { prompt: 'Prompt B' })
      const reconciled: ReconcileCall[] = []

      function Harness({ creating }: { creating: boolean }) {
        session.useAutomationCreateAttempt(
          { rows: [savedRow], isCurrentSnapshot: () => true },
          creating,
          (row, initialDraft) => reconciled.push({ row, initialDraft }),
          draftKey
        )
        return null
      }

      const renderer = create(createElement(Harness, { creating: false }))
      try {
        await act(async () => {
          await session.loadAutomationEditorDraft(formKey)
          await flushMicrotasks()
        })
        expect(session.readAutomationEditorDraft(formKey)?.prompt).toBe('Prompt A')
        expect(backing.get(`draft:${formStoreKey}`)).toBeTruthy()

        await act(async () => {
          renderer.update(createElement(Harness, { creating: true }))
          await flushMicrotasks()
        })
        expect(reconciled).toHaveLength(1)
        expect(reconciled[0]?.initialDraft?.prompt).toBe('Prompt A')
      } finally {
        await act(async () => renderer.unmount())
      }
    }
  })

  it('STA-44218: preserves Prompt B when first send succeeded, and ignores trailing whitespace in retried name', async () => {
    // Subcase A: first send (Prompt A) actually succeeded on host while retry sent Prompt B.
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44218-first-succeeded-host'
      const creationKey = 'key-first-succeeded'
      backing.set(
        `draft:${storeKeyOf(hostId)}`,
        encodeDeviceStoreValue({
          name: 'Nightly check',
          prompt: 'Prompt B',
          agentId: 'claude',
          setupId: SETUP_ID,
          sent: {
            creationKey,
            form: makeDraft({ prompt: 'Prompt B' }),
            firstForm: makeDraft({ prompt: 'Prompt A' }),
            untouched: UNTOUCHED
          }
        })
      )
      const session = await bootSession(backing)
      const draftKey = (id?: string) => session.automationEditorDraftKey(hostId, undefined, id)
      const reconciled: ReconcileCall[] = []
      function Harness() {
        session.useAutomationCreateAttempt(
          { rows: [makeRow(creationKey, { prompt: 'Prompt A' })], isCurrentSnapshot: () => true },
          true,
          (row, initialDraft) => reconciled.push({ row, initialDraft }),
          draftKey
        )
        return null
      }
      const renderer = create(createElement(Harness))
      try {
        await act(async () => {
          await session.loadAutomationEditorDraft(draftKey())
          await flushMicrotasks()
        })
        expect(reconciled).toHaveLength(1)
        expect(reconciled[0]?.initialDraft?.prompt).toBe('Prompt B')
      } finally {
        await act(async () => renderer.unmount())
      }
    }

    // Subcase B: trailing space on retried name must not falsely flip sentEntries back to refused Prompt A.
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44218-trimmed-name-host'
      const creationKey = 'key-trimmed-name'
      backing.set(
        `draft:${storeKeyOf(hostId)}`,
        encodeDeviceStoreValue({
          name: 'Nightly check',
          prompt: 'Prompt A',
          agentId: 'claude',
          setupId: SETUP_ID,
          sent: {
            creationKey,
            form: makeDraft({ name: 'Nightly check ', prompt: 'Prompt B' }),
            firstForm: makeDraft({ name: 'Nightly check', prompt: 'Prompt A' }),
            untouched: UNTOUCHED
          }
        })
      )
      const session = await bootSession(backing)
      const draftKey = (id?: string) => session.automationEditorDraftKey(hostId, undefined, id)
      const reconciled: ReconcileCall[] = []
      function Harness() {
        session.useAutomationCreateAttempt(
          {
            rows: [makeRow(creationKey, { name: 'Nightly check', prompt: 'Prompt B' })],
            isCurrentSnapshot: () => true
          },
          true,
          (row, initialDraft) => reconciled.push({ row, initialDraft }),
          draftKey
        )
        return null
      }
      const renderer = create(createElement(Harness))
      try {
        await act(async () => {
          await session.loadAutomationEditorDraft(draftKey())
          await flushMicrotasks()
        })
        expect(reconciled).toHaveLength(1)
        expect(reconciled[0]?.initialDraft?.prompt).toBe('Prompt A')
      } finally {
        await act(async () => renderer.unmount())
      }
    }
  })

  it('reconciles a normal create and preserves post-send edits on same-session retry after a lost reply', async () => {
    const backing = new Map<string, string | null>()
    const hostId = 'same-session-create-host'
    const session = await bootSession(backing)
    const draftKey = (id?: string) => session.automationEditorDraftKey(hostId, undefined, id)
    const formKey = draftKey()
    const promptADraft = makeDraft({ prompt: 'Prompt A' })
    const promptBDraft = makeDraft({ prompt: 'Prompt B' })
    const reconciled: ReconcileCall[] = []
    let attemptApi!: ReturnType<typeof session.useAutomationCreateAttempt>

    function Harness({ currentRows }: { currentRows: MobileAutomationRow[] }) {
      attemptApi = session.useAutomationCreateAttempt(
        { rows: currentRows, isCurrentSnapshot: () => true },
        true,
        (row, initialDraft) => reconciled.push({ row, initialDraft }),
        draftKey
      )
      return null
    }

    const renderer = create(createElement(Harness, { currentRows: [] }))
    try {
      await act(async () => {
        await session.loadAutomationEditorDraft(formKey)
      })
      session.saveAutomationEditorDraft(formKey, {
        name: promptADraft.name,
        prompt: promptADraft.prompt,
        agentId: promptADraft.agentId,
        setupId: promptADraft.setupId
      })
      let sentKey = ''
      const lostClient = makeRpcClient(async (_method, params) => {
        sentKey = readStringField(params, 'creationKey') ?? ''
        throw markRpcDeliveryUnknown(new Error('lost reply'))
      })
      await expect(
        attemptApi.submit(
          lostClient,
          promptADraft,
          UNTOUCHED,
          TARGETS,
          [AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY],
          () => true
        )
      ).rejects.toThrow()

      // User edits to Prompt B in the same session, then taps Add again -> host deduplicates and replies ok.
      attemptApi.observeDraft(promptBDraft)
      session.saveAutomationEditorDraft(formKey, {
        name: promptBDraft.name,
        prompt: promptBDraft.prompt,
        agentId: promptBDraft.agentId,
        setupId: promptBDraft.setupId
      })
      const savedRow = makeRow(sentKey, { prompt: 'Prompt A' })
      const dedupClient = makeRpcClient(async (): Promise<RpcResponse> => ({
        id: 'req-2',
        ok: true,
        result: { automation: savedRow.automation }
      }))
      await attemptApi.submit(
        dedupClient,
        promptBDraft,
        UNTOUCHED,
        TARGETS,
        [AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY],
        () => true
      )

      await act(async () => {
        renderer.update(createElement(Harness, { currentRows: [savedRow] }))
        await flushMicrotasks()
      })
      expect(reconciled).toHaveLength(1)
      expect(reconciled[0]?.initialDraft?.prompt).toBe('Prompt B')
    } finally {
      await act(async () => renderer.unmount())
    }
  })

  it('STA-44219: surfaces a conflict instead of overwriting existing unsaved edits and supports dismiss, keep, and replace', async () => {
    const backing = new Map<string, string | null>()
    const hostId = 'sta-44219-host'
    const creationKey = 'key-44219'
    const formStoreKey = storeKeyOf(hostId)
    const editStoreKey = storeKeyOf(hostId, 'auto-1')

    backing.set(
      `draft:${formStoreKey}`,
      encodeDeviceStoreValue({
        name: 'Nightly check',
        prompt: 'Prompt B',
        agentId: 'claude',
        setupId: SETUP_ID,
        sent: { creationKey, form: makeDraft({ prompt: 'Prompt A' }), untouched: UNTOUCHED }
      })
    )
    backing.set(
      `draft:${editStoreKey}`,
      encodeDeviceStoreValue({ name: 'Renamed locally', prompt: 'Prompt C' })
    )

    const session = await bootSession(backing)
    const draftKey = (id?: string) => session.automationEditorDraftKey(hostId, undefined, id)
    const savedRow = makeRow(creationKey, { prompt: 'Prompt A' })
    const reconciled: ReconcileCall[] = []
    let latestApi!: ReturnType<typeof session.useAutomationCreateAttempt>

    function Harness({ creating }: { creating: boolean }) {
      latestApi = session.useAutomationCreateAttempt(
        { rows: [savedRow], isCurrentSnapshot: () => true },
        creating,
        (row, initialDraft, openExisting) => reconciled.push({ row, initialDraft, openExisting }),
        draftKey
      )
      return null
    }

    const renderer = create(createElement(Harness, { creating: true }))
    try {
      await act(async () => {
        await session.loadAutomationEditorDraft(draftKey())
        await flushMicrotasks()
      })
      expect(reconciled).toHaveLength(0)
      expect(latestApi.conflict?.row.automation.id).toBe('auto-1')
      expect(decodeDeviceStoreValue(backing.get(`draft:${formStoreKey}`)!)).toMatchObject({
        prompt: 'Prompt B'
      })
      expect(decodeDeviceStoreValue(backing.get(`draft:${editStoreKey}`)!)).toMatchObject({
        name: 'Renamed locally',
        prompt: 'Prompt C'
      })

      // Dismissing keeps both drafts untouched and suppresses re-prompting while New stays open.
      await act(async () => {
        latestApi.conflict!.dismiss()
        await flushMicrotasks()
      })
      expect(latestApi.conflict).toBeNull()

      // Closing and reopening New re-shows the conflict.
      await act(async () => {
        renderer.update(createElement(Harness, { creating: false }))
        await flushMicrotasks()
      })
      await act(async () => {
        renderer.update(createElement(Harness, { creating: true }))
        await flushMicrotasks()
      })
      expect(latestApi.conflict?.row.automation.id).toBe('auto-1')

      // Choosing keepExisting opens the existing automation editor without initialDraft and leaves both drafts intact.
      await act(async () => {
        latestApi.conflict!.keepExisting()
        renderer.update(createElement(Harness, { creating: false }))
        await flushMicrotasks()
      })
      expect(reconciled).toHaveLength(1)
      expect(reconciled[0]?.openExisting).toBe(true)
      expect(reconciled[0]?.initialDraft).toBeUndefined()
      expect(decodeDeviceStoreValue(backing.get(`draft:${formStoreKey}`)!)).toMatchObject({
        prompt: 'Prompt B'
      })
      expect(decodeDeviceStoreValue(backing.get(`draft:${editStoreKey}`)!)).toMatchObject({
        prompt: 'Prompt C'
      })

      // Reopening New and choosing replace preserves non-conflicting existing edits (name) while applying Prompt B.
      await act(async () => {
        renderer.update(createElement(Harness, { creating: true }))
        await flushMicrotasks()
      })
      expect(latestApi.conflict?.row.automation.id).toBe('auto-1')
      await act(async () => {
        latestApi.conflict!.replace()
        await flushMicrotasks()
      })
      expect(reconciled).toHaveLength(2)
      expect(reconciled[1]?.initialDraft?.prompt).toBe('Prompt B')
      expect(reconciled[1]?.initialDraft?.name).toBe('Renamed locally')
      expect(backing.get(`draft:${formStoreKey}`)).toBeUndefined()
    } finally {
      await act(async () => renderer.unmount())
    }
  })

  it('STA-44219: handles shared-page edits, unreadable storage, non-conflicting merges, and coupled setup/target conflicts', async () => {
    const creationKey = 'key-44219-cases'
    const promptADraft = makeDraft({ prompt: 'Prompt A' })
    const savedRow = makeRow(creationKey, { prompt: 'Prompt A' })

    // Case 1: another page writes Prompt C after this page loaded an empty edit slot.
    {
      const hostId = 'sta-44219-shared-host'
      const backing = new Map<string, string | null>()
      backing.set(
        `draft:${storeKeyOf(hostId)}`,
        encodeDeviceStoreValue({
          name: 'Nightly check',
          prompt: 'Prompt B',
          agentId: 'claude',
          setupId: SETUP_ID,
          sent: { creationKey, form: promptADraft, untouched: UNTOUCHED }
        })
      )
      const session = await bootSession(backing, { followOtherPages: true })
      const draftKey = (id?: string) => session.automationEditorDraftKey(hostId, undefined, id)
      await session.loadAutomationEditorDraft(draftKey('auto-1'))
      backing.set(
        `draft:${storeKeyOf(hostId, 'auto-1')}`,
        encodeDeviceStoreValue({ prompt: 'Prompt C' })
      )

      const reconciled: ReconcileCall[] = []
      let api!: ReturnType<typeof session.useAutomationCreateAttempt>
      function Harness() {
        api = session.useAutomationCreateAttempt(
          { rows: [savedRow], isCurrentSnapshot: () => true },
          true,
          (row, initialDraft) => reconciled.push({ row, initialDraft }),
          draftKey
        )
        return null
      }
      const renderer = create(createElement(Harness))
      try {
        await act(async () => {
          await session.loadAutomationEditorDraft(draftKey())
          await flushMicrotasks()
        })
        expect(reconciled).toHaveLength(0)
        expect(api.conflict?.row.automation.id).toBe('auto-1')
      } finally {
        await act(async () => renderer.unmount())
      }
    }

    // Case 2: unreadable edit draft row refuses to overwrite or discard New.
    vi.resetModules()
    {
      const hostId = 'sta-44219-unreadable-host'
      const backing = new Map<string, string | null>()
      const formStoreKey = storeKeyOf(hostId)
      const editStoreKey = storeKeyOf(hostId, 'auto-1')
      backing.set(
        `draft:${formStoreKey}`,
        encodeDeviceStoreValue({
          name: 'Nightly check',
          prompt: 'Prompt B',
          agentId: 'claude',
          setupId: SETUP_ID,
          sent: { creationKey, form: promptADraft, untouched: UNTOUCHED }
        })
      )
      const session = await bootSession(backing, { failReadKey: editStoreKey })
      const draftKey = (id?: string) => session.automationEditorDraftKey(hostId, undefined, id)
      const reconciled: ReconcileCall[] = []
      function Harness() {
        session.useAutomationCreateAttempt(
          { rows: [savedRow], isCurrentSnapshot: () => true },
          true,
          (row, initialDraft) => reconciled.push({ row, initialDraft }),
          draftKey
        )
        return null
      }
      const renderer = create(createElement(Harness))
      try {
        await act(async () => {
          await session.loadAutomationEditorDraft(draftKey())
          await flushMicrotasks()
        })
        expect(reconciled).toHaveLength(0)
        expect(backing.get(`draft:${formStoreKey}`)).toBeTruthy()
      } finally {
        await act(async () => renderer.unmount())
      }
    }

    // Case 3: non-conflicting existing edit (name) merges cleanly with New edit (prompt).
    vi.resetModules()
    {
      const hostId = 'sta-44219-merge-host'
      const backing = new Map<string, string | null>()
      backing.set(
        `draft:${storeKeyOf(hostId)}`,
        encodeDeviceStoreValue({
          name: 'Nightly check',
          prompt: 'Prompt B',
          agentId: 'claude',
          setupId: SETUP_ID,
          sent: { creationKey, form: promptADraft, untouched: UNTOUCHED }
        })
      )
      backing.set(
        `draft:${storeKeyOf(hostId, 'auto-1')}`,
        encodeDeviceStoreValue({ name: 'Renamed locally' })
      )
      const session = await bootSession(backing)
      const draftKey = (id?: string) => session.automationEditorDraftKey(hostId, undefined, id)
      const reconciled: ReconcileCall[] = []
      function Harness() {
        session.useAutomationCreateAttempt(
          { rows: [savedRow], isCurrentSnapshot: () => true },
          true,
          (row, initialDraft) => reconciled.push({ row, initialDraft }),
          draftKey
        )
        return null
      }
      const renderer = create(createElement(Harness))
      try {
        await act(async () => {
          await session.loadAutomationEditorDraft(draftKey())
          await flushMicrotasks()
        })
        expect(reconciled).toHaveLength(1)
        expect(reconciled[0]?.initialDraft?.name).toBe('Renamed locally')
        expect(reconciled[0]?.initialDraft?.prompt).toBe('Prompt B')
      } finally {
        await act(async () => renderer.unmount())
      }
    }

    // Case 4: coupled target/setup fields conflict and clear stale targetEdited on replace.
    vi.resetModules()
    {
      const hostId = 'sta-44219-coupled-host'
      const backing = new Map<string, string | null>()
      backing.set(
        `draft:${storeKeyOf(hostId)}`,
        encodeDeviceStoreValue({
          name: 'Nightly check',
          prompt: 'Prompt A',
          agentId: 'claude',
          setupId: SETUP_ID,
          setupDecision: 'run',
          setupTrustHash: 'trust-hash-1',
          sent: { creationKey, form: promptADraft, untouched: UNTOUCHED }
        })
      )
      backing.set(
        `draft:${storeKeyOf(hostId, 'auto-1')}`,
        encodeDeviceStoreValue({ name: 'Keep name', setupId: 'other-setup', targetEdited: true })
      )
      const session = await bootSession(backing)
      const draftKey = (id?: string) => session.automationEditorDraftKey(hostId, undefined, id)
      const reconciled: ReconcileCall[] = []
      let api!: ReturnType<typeof session.useAutomationCreateAttempt>
      function Harness() {
        api = session.useAutomationCreateAttempt(
          { rows: [savedRow], isCurrentSnapshot: () => true },
          true,
          (row, initialDraft) => reconciled.push({ row, initialDraft }),
          draftKey
        )
        return null
      }
      const renderer = create(createElement(Harness))
      try {
        await act(async () => {
          await session.loadAutomationEditorDraft(draftKey())
          await flushMicrotasks()
        })
        expect(reconciled).toHaveLength(0)
        expect(api.conflict?.row.automation.id).toBe('auto-1')
        await act(async () => {
          api.conflict!.replace()
          await flushMicrotasks()
        })
        expect(reconciled).toHaveLength(1)
        expect(reconciled[0]?.initialDraft?.name).toBe('Keep name')
        expect(reconciled[0]?.initialDraft?.setupId).toBe(SETUP_ID)
        expect(reconciled[0]?.initialDraft?.setupDecision).toBe('run')
        expect(reconciled[0]?.initialDraft?.targetEdited).toBeUndefined()
      } finally {
        await act(async () => renderer.unmount())
      }
    }
  })
})
