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
import type { AutomationDraft } from './automation-draft'
import {
  SETUP_ID,
  TARGETS,
  UNTOUCHED,
  bootSession,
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

/** Mounts an automation's edit form as it opens on `listed`. */
async function mountEditForm(editKey: string, listed: AutomationDraft) {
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

describe('automation editor draft shrink and trimmed reset regressions', () => {
  it('a later rebase keeps edits and a picked target, and drops fields put back to the saved value', async () => {
    const session = await bootSession(new Map<string, string | null>())
    const editKey = session.automationEditorDraftKey('later-rebase-host', undefined, 'auto-1')
    const saved = makeDraft({ prompt: 'Saved', rrule: '0 9 * * *' })
    const { form, unmount } = await mountEditForm(editKey, saved)
    try {
      await act(async () => form().rebase(saved))
      await act(async () => {
        form().choose(['rrule', 'prompt', 'setupId', 'workspaceMode', 'workspaceId'])
        form().setDraft((now) => ({
          ...now,
          prompt: 'Typed',
          workspaceId: 'picked',
          targetEdited: true
        }))
      })
      await act(async () =>
        form().rebase({
          ...saved,
          rrule: '0 18 * * *',
          workspaceMode: 'existing',
          workspaceId: 'w2'
        })
      )
      expect(form().draft).toMatchObject({
        prompt: 'Typed',
        rrule: '0 18 * * *',
        workspaceMode: 'new_per_run',
        workspaceId: 'picked'
      })
    } finally {
      await unmount()
    }
  })

  it('a restored text edit does not put back the target the desktop has changed since', async () => {
    const session = await bootSession(new Map<string, string | null>())
    const editKey = session.automationEditorDraftKey('restored-text-host', undefined, 'auto-1')
    session.saveAutomationEditorDraft(editKey, { prompt: 'Typed', targetEdited: true })
    const listed = makeDraft({ prompt: 'Saved', workspaceMode: 'existing', workspaceId: 'w1' })
    const { form, unmount } = await mountEditForm(editKey, listed)
    try {
      await act(async () => form().rebase({ ...listed, workspaceId: 'w2' }))
      expect(form().draft).toMatchObject({ prompt: 'Typed', workspaceId: 'w2' })
    } finally {
      await unmount()
    }
  })

  it('STA-44453: refuses oversized edits without deleting the last saved draft or sent state, and resumes autosave once shortened', async () => {
    const huge = highEntropyText(650_000, 0xabcdef01)
    expect(encodeDeviceStoreValue({ prompt: huge }).length).toBeGreaterThan(
      DEVICE_STORE_MAX_VALUE_LENGTH
    )

    // Subcase A: unsent draft keeps the last fitting copy on disk when oversized edits are flushed,
    // does not clobber in-memory edits on followOtherPages, and resumes saving once trimmed back under cap.
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44453-unsent-host'
      const formStoreKey = storeKeyOf(hostId)
      let notifyPages: ((writing: boolean) => void) | undefined
      const s1 = await mountAttempt(
        hostId,
        backing,
        { rows: [], creating: true },
        { followOtherPages: (listener) => void (notifyPages = listener) }
      )
      try {
        const formKey = s1.draftKey()
        s1.session.saveAutomationEditorDraft(formKey, {
          name: 'Saved draft',
          prompt: 'Earlier fitting text',
          agentId: 'claude',
          setupId: SETUP_ID
        })
        s1.session.flushPendingDraftRow(formKey)
        await s1.session.loadAutomationEditorDraft(formKey)
        expect(decodeDeviceStoreValue(backing.get(`draft:${formStoreKey}`)!)).toMatchObject({
          name: 'Saved draft',
          prompt: 'Earlier fitting text'
        })

        s1.session.saveAutomationEditorDraft(formKey, {
          name: 'Saved draft',
          prompt: huge,
          agentId: 'claude',
          setupId: SETUP_ID
        })
        s1.session.flushPendingDraftRow(formKey)
        await s1.session.loadAutomationEditorDraft(formKey)
        expect(backing.get(`draft:${formStoreKey}`)).toBeTruthy()
        expect(decodeDeviceStoreValue(backing.get(`draft:${formStoreKey}`)!)).toMatchObject({
          name: 'Saved draft',
          prompt: 'Earlier fitting text'
        })

        notifyPages?.(false)
        await s1.session.loadAutomationEditorDraft(formKey)
        expect(s1.session.readAutomationEditorDraft(formKey)?.prompt).toBe(huge)
      } finally {
        await s1.unmount()
      }

      vi.resetModules()
      const s2 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        const formKey = s2.draftKey()
        expect(s2.session.readAutomationEditorDraft(formKey)).toMatchObject({
          name: 'Saved draft',
          prompt: 'Earlier fitting text'
        })

        s2.session.saveAutomationEditorDraft(formKey, {
          name: 'Saved draft',
          prompt: huge,
          agentId: 'claude',
          setupId: SETUP_ID
        })
        s2.session.flushPendingDraftRow(formKey)
        await s2.session.loadAutomationEditorDraft(formKey)
        expect(decodeDeviceStoreValue(backing.get(`draft:${formStoreKey}`)!)).toMatchObject({
          prompt: 'Earlier fitting text'
        })

        s2.session.saveAutomationEditorDraft(formKey, {
          name: 'Saved draft',
          prompt: 'Shortened fitting text',
          agentId: 'claude',
          setupId: SETUP_ID
        })
        s2.session.flushPendingDraftRow(formKey)
        await s2.session.loadAutomationEditorDraft(formKey)
        expect(decodeDeviceStoreValue(backing.get(`draft:${formStoreKey}`)!)).toMatchObject({
          name: 'Saved draft',
          prompt: 'Shortened fitting text'
        })
      } finally {
        await s2.unmount()
      }
    }

    // Subcase B: previously sent draft keeps its fitting draft + creationKey on disk when oversized edits are flushed.
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44453-sent-host'
      const formStoreKey = storeKeyOf(hostId)
      let key = ''
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        const formKey = s1.draftKey()
        const d1 = makeDraft({ prompt: 'Fitting sent prompt' })
        s1.session.saveAutomationEditorDraft(formKey, {
          name: d1.name,
          prompt: d1.prompt,
          agentId: d1.agentId,
          setupId: d1.setupId
        })
        await expect(
          s1.api().submit(
            makeRpcClient(async (_m, params) => {
              key = readStringField(params, 'creationKey') ?? ''
              throw markRpcDeliveryUnknown(new Error('lost reply'))
            }),
            d1,
            UNTOUCHED,
            TARGETS,
            [AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY],
            () => true
          )
        ).rejects.toThrow()

        s1.session.saveAutomationEditorDraft(formKey, {
          name: d1.name,
          prompt: huge,
          agentId: d1.agentId,
          setupId: d1.setupId
        })
        s1.session.flushPendingDraftRow(formKey)
        await s1.session.loadAutomationEditorDraft(formKey)
        const stored = decodeDeviceStoreValue(backing.get(`draft:${formStoreKey}`)!)
        expect(readStringField(stored, 'prompt')).toBe('Fitting sent prompt')
        expect(readStringField(readObjectField(stored, 'sent'), 'creationKey')).toBe(key)

        // Shortening back under cap resumes autosave while keeping creationKey intact.
        s1.session.saveAutomationEditorDraft(formKey, {
          name: d1.name,
          prompt: 'Shortened sent edit',
          agentId: d1.agentId,
          setupId: d1.setupId
        })
        s1.session.flushPendingDraftRow(formKey)
        await s1.session.loadAutomationEditorDraft(formKey)
        const updated = decodeDeviceStoreValue(backing.get(`draft:${formStoreKey}`)!)
        expect(readStringField(updated, 'prompt')).toBe('Shortened sent edit')
        expect(readStringField(readObjectField(updated, 'sent'), 'creationKey')).toBe(key)
      } finally {
        await s1.unmount()
      }
    }
  })

  it('STA-44454: preserves explicit resets back to default fields after trimmed sent history and restart without reverting untouched desktop edits', async () => {
    const p1 = highEntropyText(290_000, 0x31415926)
    const p2 = highEntropyText(290_000, 0x27182818)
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

    // Subcase A: reset grace back to default ('720') alongside large prompt B; desktop edits untouched rrule.
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44454-reset-with-prompt-host'
      let key = ''
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        const d1 = makeDraft({ prompt: p1, grace: '0' })
        s1.session.saveAutomationEditorDraft(s1.draftKey(), {
          name: d1.name,
          prompt: d1.prompt,
          agentId: d1.agentId,
          setupId: d1.setupId,
          grace: '0'
        })
        await expect(
          submitWith(s1, d1, async (_m, params) => {
            key = readStringField(params, 'creationKey') ?? ''
            throw markRpcDeliveryUnknown(new Error('lost reply'))
          })
        ).rejects.toThrow()

        s1.session.saveAutomationEditorDraft(s1.draftKey(), {
          name: d1.name,
          prompt: p2,
          agentId: d1.agentId,
          setupId: d1.setupId
        })
        s1.session.flushPendingDraftRow(s1.draftKey())
        await s1.session.loadAutomationEditorDraft(s1.draftKey())
      } finally {
        await s1.unmount()
      }

      const beforeReconcile = new Map(backing)
      vi.resetModules()
      const s2 = await mountAttempt(hostId, backing, {
        rows: [makeRow(key, { prompt: p1, missedRunGraceMinutes: 0, rrule: '0 10 * * *' })],
        creating: true
      })
      try {
        expect(s2.reconciled).toHaveLength(1)
        expect(s2.reconciled[0]?.initialDraft).toMatchObject({
          prompt: p2,
          grace: '720',
          rrule: '0 10 * * *'
        })
      } finally {
        await s2.unmount()
      }

      // Retrying after trimmed restart with grace reset to default still preserves grace='720' over Send #1's host row.
      vi.resetModules()
      const s3 = await mountAttempt(hostId, beforeReconcile, { rows: [], creating: true })
      try {
        const d2 = makeDraft({ prompt: p2, grace: '720' })
        s3.api().observeDraft(d2)
        const hostSaved = makeRow(key, {
          prompt: p1,
          missedRunGraceMinutes: 0,
          rrule: '0 10 * * *'
        })
        await submitWith(s3, d2, async () => ({
          id: 'req-retry',
          ok: true,
          result: { automation: hostSaved.automation }
        }))
        await s3.update({ rows: [hostSaved] })
        expect(s3.reconciled).toHaveLength(1)
        expect(s3.reconciled[0]?.initialDraft).toMatchObject({
          prompt: p2,
          grace: '720',
          rrule: '0 10 * * *'
        })
      } finally {
        await s3.unmount()
      }
    }

    // Subcase B: resetting grace back to '720' is the ONLY change after send -> must NOT silently clear New draft.
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44454-solo-reset-host'
      let key = ''
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        const d1 = makeDraft({ prompt: p1, grace: '0' })
        s1.session.saveAutomationEditorDraft(s1.draftKey(), {
          name: d1.name,
          prompt: d1.prompt,
          agentId: d1.agentId,
          setupId: d1.setupId,
          grace: '0'
        })
        await expect(
          submitWith(s1, d1, async (_m, params) => {
            key = readStringField(params, 'creationKey') ?? ''
            throw markRpcDeliveryUnknown(new Error('lost reply'))
          })
        ).rejects.toThrow()

        s1.session.saveAutomationEditorDraft(s1.draftKey(), {
          name: d1.name,
          prompt: d1.prompt,
          agentId: d1.agentId,
          setupId: d1.setupId
        })
        s1.session.flushPendingDraftRow(s1.draftKey())
        await s1.session.loadAutomationEditorDraft(s1.draftKey())
      } finally {
        await s1.unmount()
      }

      vi.resetModules()
      const s2 = await mountAttempt(hostId, backing, {
        rows: [makeRow(key, { prompt: p1, missedRunGraceMinutes: 0, rrule: '0 10 * * *' })],
        creating: false
      })
      try {
        expect(s2.reconciled).toHaveLength(0)
        expect(backing.get(`draft:${storeKeyOf(hostId)}`)).toBeTruthy()
        await s2.update({ creating: true })
        expect(s2.reconciled).toHaveLength(1)
        expect(s2.reconciled[0]?.initialDraft).toMatchObject({
          prompt: p1,
          grace: '720',
          rrule: '0 10 * * *'
        })
      } finally {
        await s2.unmount()
      }
    }

    // Subcase C: other fields reset to default (rrule, baseBranch) also survive trimmed restart without reverting desktop timezone edit.
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44454-other-defaults-host'
      let key = ''
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        const d1 = makeDraft({ prompt: p1, rrule: '0 8 * * *', baseBranch: 'develop' })
        s1.session.saveAutomationEditorDraft(s1.draftKey(), {
          name: d1.name,
          prompt: d1.prompt,
          agentId: d1.agentId,
          setupId: d1.setupId,
          rrule: '0 8 * * *',
          baseBranch: 'develop'
        })
        await expect(
          submitWith(s1, d1, async (_m, params) => {
            key = readStringField(params, 'creationKey') ?? ''
            throw markRpcDeliveryUnknown(new Error('lost reply'))
          })
        ).rejects.toThrow()

        s1.session.saveAutomationEditorDraft(s1.draftKey(), {
          name: d1.name,
          prompt: d1.prompt,
          agentId: d1.agentId,
          setupId: d1.setupId
        })
        s1.session.flushPendingDraftRow(s1.draftKey())
        await s1.session.loadAutomationEditorDraft(s1.draftKey())
      } finally {
        await s1.unmount()
      }

      vi.resetModules()
      const s2 = await mountAttempt(hostId, backing, {
        rows: [
          makeRow(key, {
            prompt: p1,
            rrule: '0 8 * * *',
            baseBranch: 'develop',
            timezone: 'America/New_York'
          })
        ],
        creating: true
      })
      try {
        expect(s2.reconciled).toHaveLength(1)
        expect(s2.reconciled[0]?.initialDraft).toMatchObject({
          prompt: p1,
          rrule: '0 9 * * 1-5',
          baseBranch: '',
          timezone: 'America/New_York'
        })
      } finally {
        await s2.unmount()
      }
    }

    // Subcase D: MAX_PRIOR_SENT_FORMS overflow preserves reset to default without reverting untouched desktop edits.
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44454-overflow-host'
      let key = ''
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        for (let i = 1; i <= 11; i += 1) {
          const grace = i === 2 ? '0' : '720'
          const d = makeDraft({ prompt: `Small ${i}`, grace })
          s1.session.saveAutomationEditorDraft(s1.draftKey(), {
            name: d.name,
            prompt: d.prompt,
            agentId: d.agentId,
            setupId: d.setupId,
            ...(grace !== '720' ? { grace } : {})
          })
          await expect(
            submitWith(s1, d, async (_m, params) => {
              key = readStringField(params, 'creationKey') ?? ''
              return { id: `req-${i}`, ok: false, error: { code: 'forbidden', message: 'Denied' } }
            })
          ).rejects.toThrow()
        }
        s1.session.flushPendingDraftRow(s1.draftKey())
        await s1.session.loadAutomationEditorDraft(s1.draftKey())
      } finally {
        await s1.unmount()
      }

      vi.resetModules()
      const s2 = await mountAttempt(hostId, backing, {
        rows: [makeRow(key, { prompt: 'Small 2', missedRunGraceMinutes: 0, rrule: '0 10 * * *' })],
        creating: true
      })
      try {
        expect(s2.reconciled).toHaveLength(1)
        expect(s2.reconciled[0]?.initialDraft).toMatchObject({
          prompt: 'Small 11',
          grace: '720',
          rrule: '0 10 * * *'
        })
      } finally {
        await s2.unmount()
      }
    }

    // Subcase E: wire-normalized defaults in trimmed sent.form do not enter trimmedFields or revert desktop edits,
    // and differing setupTrustHash in priors does not emit phantom edits.
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44454-normalized-trimmed-host'
      let key = ''
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        const d1 = makeDraft({
          prompt: p1,
          reuseSession: true,
          precheckCommand: '   ',
          precheckTimeout: '120',
          extraAgentArgs: '   ',
          setupTrustHash: 'trust-hash-1'
        })
        s1.session.saveAutomationEditorDraft(s1.draftKey(), {
          name: d1.name,
          prompt: d1.prompt,
          agentId: d1.agentId,
          setupId: d1.setupId,
          reuseSession: true,
          precheckCommand: '   ',
          precheckTimeout: '120',
          extraAgentArgs: '   ',
          setupTrustHash: 'trust-hash-1'
        })
        await expect(
          submitWith(s1, d1, async (_m, params) => {
            key = readStringField(params, 'creationKey') ?? ''
            throw markRpcDeliveryUnknown(new Error('lost reply'))
          })
        ).rejects.toThrow()

        // User clears back to defaults alongside p2 -> sent.form is trimmed.
        s1.session.saveAutomationEditorDraft(s1.draftKey(), {
          name: d1.name,
          prompt: p2,
          agentId: d1.agentId,
          setupId: d1.setupId
        })
        s1.session.flushPendingDraftRow(s1.draftKey())
        await s1.session.loadAutomationEditorDraft(s1.draftKey())
        const shrunkSent = readObjectField(
          decodeDeviceStoreValue(backing.get(`draft:${storeKeyOf(hostId)}`)!),
          'sent'
        )
        const trimmedFields = readObjectField(shrunkSent, 'trimmedFields')
        expect(Array.isArray(trimmedFields)).toBe(true)
        expect(trimmedFields).not.toContain('reuseSession')
        expect(trimmedFields).not.toContain('precheckCommand')
        expect(trimmedFields).not.toContain('precheckTimeout')
        expect(trimmedFields).not.toContain('extraAgentArgs')
        expect(trimmedFields).not.toContain('setupTrustHash')
      } finally {
        await s1.unmount()
      }

      vi.resetModules()
      const s2 = await mountAttempt(hostId, backing, {
        rows: [
          makeRow(key, {
            prompt: p1,
            precheck: { command: 'npm test', timeoutSeconds: 90 },
            extraAgentArgs: '--verbose'
          })
        ],
        creating: true
      })
      try {
        expect(s2.reconciled).toHaveLength(1)
        expect(s2.reconciled[0]?.initialDraft).toMatchObject({
          prompt: p2,
          precheckCommand: 'npm test',
          precheckTimeout: '90',
          extraAgentArgs: '--verbose'
        })
      } finally {
        await s2.unmount()
      }

      // setupTrustHash differing between priors and sent.form under trimmed:true must still settle cleanly.
      vi.resetModules()
      const trustBacking = new Map<string, string | null>()
      const trustHost = 'sta-44454-trust-hash-priors-host'
      seedNewDraft(trustBacking, trustHost, {
        prompt: 'Small trust prompt',
        setupDecision: 'run',
        setupTrustHash: 'hash-2',
        sent: {
          creationKey: 'key-trust-priors',
          form: makeDraft({
            prompt: 'Small trust prompt',
            setupDecision: 'run',
            setupTrustHash: 'hash-2'
          }),
          firstForm: makeDraft({
            prompt: 'Earlier prompt',
            setupDecision: 'inherit'
          }),
          trimmed: true,
          untouched: UNTOUCHED
        }
      })
      const s3 = await mountAttempt(trustHost, trustBacking, {
        rows: [
          makeRow('key-trust-priors', {
            prompt: 'Small trust prompt',
            setupDecision: 'run'
          })
        ],
        creating: true
      })
      try {
        expect(s3.reconciled).toHaveLength(1)
        expect(s3.reconciled[0]?.initialDraft).toBeUndefined()
      } finally {
        await s3.unmount()
      }
    }
  })
})
