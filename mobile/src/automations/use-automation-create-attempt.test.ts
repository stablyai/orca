// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY } from '#shared/automations/automation-runtime-capabilities'
import {
  DEVICE_STORE_MAX_VALUE_LENGTH,
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../device-store/device-store-value-codec'
import { markRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import type { AutomationDraft } from './automation-draft'
import {
  SETUP_ID,
  TARGETS,
  UNTOUCHED,
  bootSession,
  flushMicrotasks,
  highEntropyText,
  makeDraft,
  makeRow,
  makeRpcClient,
  mountAttempt,
  readObjectField,
  readStringField,
  seedNewDraft,
  storeKeyOf
} from './use-automation-create-attempt.test-fixture'

afterEach(() => {
  vi.useRealTimers()
  vi.resetModules()
})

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

  it('a later rebase keeps edits and a picked target, and drops fields put back to the saved value', async () => {
    const session = await bootSession(new Map<string, string | null>())
    const { useAutomationEditorDraft } = await import('./use-automation-editor-draft')
    const editKey = session.automationEditorDraftKey('later-rebase-host', undefined, 'auto-1')
    const saved = makeDraft({ prompt: 'Saved', rrule: '0 9 * * *' })
    let form!: ReturnType<typeof useAutomationEditorDraft>
    function Harness() {
      form = useAutomationEditorDraft(editKey, () => saved, undefined)
      return null
    }
    let renderer!: ReturnType<typeof create>
    await act(async () => void (renderer = create(createElement(Harness))))
    try {
      await act(async () => form.rebase(saved))
      await act(async () => {
        form.choose(['rrule', 'prompt', 'setupId', 'workspaceMode', 'workspaceId'])
        form.setDraft((now) => ({
          ...now,
          prompt: 'Typed',
          workspaceId: 'picked',
          targetEdited: true
        }))
      })
      await act(async () =>
        form.rebase({ ...saved, rrule: '0 18 * * *', workspaceMode: 'existing', workspaceId: 'w2' })
      )
      expect(form.draft).toMatchObject({
        prompt: 'Typed',
        rrule: '0 18 * * *',
        workspaceMode: 'new_per_run',
        workspaceId: 'picked'
      })
    } finally {
      await act(async () => renderer.unmount())
    }
  })

  it('STA-44348: avoids duplicating sent forms on fresh send and trims oversized sent history without reverting desktop edits or phantom fields', async () => {
    const saveDraft = (m: Awaited<ReturnType<typeof mountAttempt>>, d: AutomationDraft) =>
      m.session.saveAutomationEditorDraft(m.draftKey(), {
        name: d.name,
        prompt: d.prompt,
        agentId: d.agentId,
        setupId: d.setupId
      })
    const submitWith = (
      m: Awaited<ReturnType<typeof mountAttempt>>,
      d: AutomationDraft,
      sendRequest: RpcClient['sendRequest']
    ) =>
      m
        .api()
        .submit(
          makeRpcClient(sendRequest),
          d,
          UNTOUCHED,
          TARGETS,
          [AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY],
          () => true
        )

    // Subcase A: fresh send omits redundant firstForm/priorForms; a ~170 KiB prompt + post-refusal edits survive restart.
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44348-fresh-host'
      const p1 = highEntropyText(170_000, 0x12345678)
      const p2 = `${p1}\nFollow-up instruction`
      const d1 = makeDraft({ prompt: p1 })
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        saveDraft(s1, d1)
        s1.session.flushPendingDraftRow(s1.draftKey())
        await s1.session.loadAutomationEditorDraft(s1.draftKey())
        await expect(
          submitWith(s1, d1, async () => ({
            id: 'req-1',
            ok: false,
            error: { code: 'automation_destination_invalid', message: 'Invalid destination' }
          }))
        ).rejects.toThrow()
        const sent = readObjectField(
          decodeDeviceStoreValue(backing.get(`draft:${storeKeyOf(hostId)}`)!),
          'sent'
        )
        expect(readStringField(sent, 'creationKey')).toBeTruthy()
        expect(readObjectField(sent, 'firstForm')).toBeUndefined()
        expect(readObjectField(sent, 'priorForms')).toBeUndefined()
        saveDraft(s1, makeDraft({ name: 'Updated name', prompt: p2 }))
        s1.session.flushPendingDraftRow(s1.draftKey())
        await s1.session.loadAutomationEditorDraft(s1.draftKey())
      } finally {
        await s1.unmount()
      }
      vi.resetModules()
      const s2 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        expect(s2.session.readAutomationEditorDraft(s2.draftKey())).toMatchObject({
          name: 'Updated name',
          prompt: p2
        })
      } finally {
        await s2.unmount()
      }
    }

    // Subcase B: ~290 KiB prompt trims sent.form to keep edits + creationKey; adopt ignores our shrunk copy;
    // restart preserves desktop rrule, retries reuse key without losing prompt2, and wire-normalized fields don't cause phantom edits.
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44348-shrink-host'
      const p1 = highEntropyText(290_000, 0x2468ace1)
      const p2 = highEntropyText(290_000, 0x13579bdf)
      expect(encodeDeviceStoreValue({ prompt: p1 }).length).toBeLessThan(
        DEVICE_STORE_MAX_VALUE_LENGTH
      )
      expect(encodeDeviceStoreValue({ a: p1, b: p2 }).length).toBeGreaterThan(
        DEVICE_STORE_MAX_VALUE_LENGTH
      )
      let key = ''
      let notifyPages: ((writing: boolean) => void) | undefined
      const s1 = await mountAttempt(
        hostId,
        backing,
        { rows: [], creating: true },
        { followOtherPages: (listener) => void (notifyPages = listener) }
      )
      try {
        const d1 = makeDraft({ prompt: p1 })
        saveDraft(s1, d1)
        await expect(
          submitWith(s1, d1, async (_m, params) => {
            key = readStringField(params, 'creationKey') ?? ''
            throw markRpcDeliveryUnknown(new Error('lost reply'))
          })
        ).rejects.toThrow()
        notifyPages?.(false)
        await s1.session.loadAutomationEditorDraft(s1.draftKey())
        expect(s1.session.readSentAutomation(s1.draftKey())?.form?.prompt).toBe(p1)
        saveDraft(s1, makeDraft({ name: 'Edited after cap', prompt: p2 }))
        s1.session.flushPendingDraftRow(s1.draftKey())
        await s1.session.loadAutomationEditorDraft(s1.draftKey())
        const shrunkSent = readObjectField(
          decodeDeviceStoreValue(backing.get(`draft:${storeKeyOf(hostId)}`)!),
          'sent'
        )
        expect(readObjectField(shrunkSent, 'form')).toBeUndefined()
        expect(readObjectField(shrunkSent, 'trimmed')).toBe(true)
      } finally {
        await s1.unmount()
      }
      const beforeReconcile = new Map(backing)
      vi.resetModules()
      const s2 = await mountAttempt(hostId, backing, {
        rows: [makeRow(key, { prompt: p1, rrule: '0 10 * * *' })],
        creating: true
      })
      try {
        expect(s2.reconciled[0]?.initialDraft).toMatchObject({
          name: 'Edited after cap',
          prompt: p2,
          rrule: '0 10 * * *'
        })
      } finally {
        await s2.unmount()
      }
      vi.resetModules()
      const s3 = await mountAttempt(hostId, beforeReconcile, { rows: [], creating: true })
      try {
        const d2 = makeDraft({ name: 'Edited after cap', prompt: p2 })
        s3.api().observeDraft(d2)
        const hostSaved = makeRow(key, { prompt: p1, rrule: '0 10 * * *' })
        let retryKey = ''
        await submitWith(s3, d2, async (_m, params) => {
          retryKey = readStringField(params, 'creationKey') ?? ''
          return { id: 'req-retry', ok: true, result: { automation: hostSaved.automation } }
        })
        expect(retryKey).toBe(key)
        await s3.update({ rows: [hostSaved] })
        expect(s3.reconciled[0]?.initialDraft).toMatchObject({
          name: 'Edited after cap',
          prompt: p2,
          rrule: '0 10 * * *'
        })
      } finally {
        await s3.unmount()
      }
      // Wire-normalized fields (setupTrustHash, reuseSession under new_per_run, precheck outer/blank spaces,
      // lowercase RRULE, blank extraAgentArgs, and baseBranch/setupDecision under existing mode) settle cleanly when sent.form was dropped.
      vi.resetModules()
      const cleanBacking = new Map<string, string | null>()
      seedNewDraft(cleanBacking, 'sta-44348-clean-host', {
        prompt: p1,
        setupTrustHash: 'trust-hash-1',
        reuseSession: true,
        precheckCommand: ' npm test ',
        precheckTimeout: '90',
        rrule: 'freq=daily;interval=1',
        extraAgentArgs: '   ',
        sent: { creationKey: 'key-clean', untouched: UNTOUCHED, trimmed: true }
      })
      const s4 = await mountAttempt('sta-44348-clean-host', cleanBacking, {
        rows: [
          makeRow('key-clean', {
            prompt: p1,
            precheck: { command: 'npm test', timeoutSeconds: 90 },
            rrule: 'FREQ=DAILY;INTERVAL=1'
          })
        ],
        creating: true
      })
      try {
        expect(s4.reconciled).toHaveLength(1)
        expect(s4.reconciled[0]?.initialDraft).toBeUndefined()
      } finally {
        await s4.unmount()
      }
      vi.resetModules()
      const existingModeBacking = new Map<string, string | null>()
      seedNewDraft(existingModeBacking, 'sta-44348-existing-mode-host', {
        prompt: p1,
        workspaceMode: 'existing',
        workspaceId: 'ws-1',
        baseBranch: 'main',
        setupDecision: 'run',
        precheckCommand: '   ',
        precheckTimeout: '120',
        sent: { creationKey: 'key-existing', untouched: UNTOUCHED, trimmed: true }
      })
      const s5 = await mountAttempt('sta-44348-existing-mode-host', existingModeBacking, {
        rows: [
          makeRow('key-existing', {
            prompt: p1,
            workspaceMode: 'existing',
            workspaceId: 'ws-1',
            baseBranch: null,
            setupDecision: 'inherit'
          })
        ],
        creating: true
      })
      try {
        expect(s5.reconciled).toHaveLength(1)
        expect(s5.reconciled[0]?.initialDraft).toBeUndefined()
      } finally {
        await s5.unmount()
      }
    }

    // Subcase C: distinct large retries trim firstForm while keeping sent.form, preserving edits AND desktop rrule when host saved trimmed firstForm;
    // 10+ small retries do not mark trimmed or revert desktop edits.
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44348-retries-host'
      const [p1, p2] = [
        highEntropyText(180_000, 0x11111111),
        highEntropyText(180_000, 0x22222222)
      ] as const
      let key = ''
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        const d1 = makeDraft({ prompt: p1 })
        saveDraft(s1, d1)
        await expect(
          submitWith(s1, d1, async (_m, params) => {
            key = readStringField(params, 'creationKey') ?? ''
            return { id: 'req-1', ok: false, error: { code: 'forbidden', message: 'Denied' } }
          })
        ).rejects.toThrow()
        const d2 = makeDraft({ prompt: p2 })
        saveDraft(s1, d2)
        await expect(
          submitWith(s1, d2, async () => {
            throw markRpcDeliveryUnknown(new Error('lost reply'))
          })
        ).rejects.toThrow()
        saveDraft(s1, makeDraft({ name: 'Third edit', prompt: p2 }))
        s1.session.flushPendingDraftRow(s1.draftKey())
        await s1.session.loadAutomationEditorDraft(s1.draftKey())
        const shrunkSent = readObjectField(
          decodeDeviceStoreValue(backing.get(`draft:${storeKeyOf(hostId)}`)!),
          'sent'
        )
        expect(readObjectField(shrunkSent, 'firstForm')).toBeUndefined()
        expect(readStringField(readObjectField(shrunkSent, 'form'), 'prompt')).toBe(p2)
        expect(readObjectField(shrunkSent, 'trimmed')).toBe(true)
      } finally {
        await s1.unmount()
      }
      vi.resetModules()
      const s2 = await mountAttempt(hostId, backing, {
        rows: [makeRow(key, { prompt: p1, rrule: '0 10 * * *' })],
        creating: true
      })
      try {
        expect(s2.reconciled[0]?.initialDraft).toMatchObject({
          name: 'Third edit',
          prompt: p2,
          rrule: '0 10 * * *'
        })
      } finally {
        await s2.unmount()
      }
      // 11 small distinct retries cap priorForms without setting trimmed: desktop edit to rrule is not reverted.
      vi.resetModules()
      const smallBacking = new Map<string, string | null>()
      const smallHost = 'sta-44348-small-retries-host'
      let smallKey = ''
      const s3 = await mountAttempt(smallHost, smallBacking, { rows: [], creating: true })
      try {
        for (let i = 1; i <= 11; i += 1) {
          const d = makeDraft({ prompt: `Small ${i}` })
          saveDraft(s3, d)
          await expect(
            submitWith(s3, d, async (_m, params) => {
              smallKey = readStringField(params, 'creationKey') ?? ''
              return { id: `req-${i}`, ok: false, error: { code: 'forbidden', message: 'Denied' } }
            })
          ).rejects.toThrow()
        }
        const persistedSent = readObjectField(
          decodeDeviceStoreValue(smallBacking.get(`draft:${storeKeyOf(smallHost)}`)!),
          'sent'
        )
        expect(readObjectField(persistedSent, 'trimmed')).toBeUndefined()
      } finally {
        await s3.unmount()
      }
      vi.resetModules()
      const s4 = await mountAttempt(smallHost, smallBacking, {
        rows: [makeRow(smallKey, { prompt: 'Small 11', rrule: '0 10 * * *' })],
        creating: true
      })
      try {
        expect(s4.reconciled).toHaveLength(1)
        expect(s4.reconciled[0]?.initialDraft).toBeUndefined()
      } finally {
        await s4.unmount()
      }
    }
  })
})
