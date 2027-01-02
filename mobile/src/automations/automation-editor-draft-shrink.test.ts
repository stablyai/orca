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
import { draftTextHash } from '../drafts/durable-draft-rows'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { normalizedDraftFieldHash, type AutomationDraft } from './automation-draft'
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

describe('automation editor draft shrink and trimmed reset regressions', () => {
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
              throw s1.session.markRpcDeliveryUnknown(new Error('lost reply'))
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
            throw s1.session.markRpcDeliveryUnknown(new Error('lost reply'))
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
            throw s1.session.markRpcDeliveryUnknown(new Error('lost reply'))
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
            throw s1.session.markRpcDeliveryUnknown(new Error('lost reply'))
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
              return { id: `req-${i}`, ok: false, error: { code: 'internal_error', message: '' } }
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

    // Subcase E: wire-normalized defaults in trimmed sent.form hash to default values without reverting desktop edits,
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
            throw s1.session.markRpcDeliveryUnknown(new Error('lost reply'))
          })
        ).rejects.toThrow()

        // User clears back to defaults alongside p2 -> sent.form is trimmed into trimmedForms.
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
        const trimmedForms = readObjectField(shrunkSent, 'trimmedForms')
        expect(Array.isArray(trimmedForms)).toBe(true)
        const digest = Array.isArray(trimmedForms) ? trimmedForms[0] : undefined
        expect(readStringField(digest, 'reuseSession')).toBe(
          normalizedDraftFieldHash('reuseSession', false, UNTOUCHED)
        )
        expect(readStringField(digest, 'precheckCommand')).toBe(
          normalizedDraftFieldHash('precheckCommand', '', UNTOUCHED)
        )
        expect(readStringField(digest, 'precheckTimeout')).toBe(
          normalizedDraftFieldHash('precheckTimeout', '60', UNTOUCHED)
        )
        expect(readStringField(digest, 'extraAgentArgs')).toBe(
          normalizedDraftFieldHash('extraAgentArgs', '', UNTOUCHED)
        )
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

  it('STA-44534: does not overwrite newer computer grace or prompt after trimmed sent history', async () => {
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

    // Subcase A: 11-try grace path (try 1=720, try 2=0 overflowed, tries 3..11=720) + computer edits grace 720 -> 60.
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44534-11-try-grace-host'
      let key = ''
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        for (let i = 1; i <= 11; i += 1) {
          const grace = i === 2 ? '0' : '720'
          const d = makeDraft({ prompt: `Grace prompt ${i}`, grace })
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
              if (i < 11) {
                return {
                  id: `req-${i}`,
                  ok: false,
                  error: { code: 'internal_error', message: 'Failed' }
                }
              }
              throw s1.session.markRpcDeliveryUnknown(new Error('lost reply'))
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
        rows: [makeRow(key, { prompt: 'Grace prompt 11', missedRunGraceMinutes: 60 })],
        creating: true
      })
      try {
        expect(s2.reconciled).toHaveLength(1)
        expect(s2.reconciled[0]?.initialDraft).toBeUndefined()
      } finally {
        await s2.unmount()
      }
    }

    // Subcase B: 2-try size-pressure path (try 1 large prompt + grace=0 trimmed, try 2 large prompt + grace=720)
    // preserves computer's newer grace (60) and computer's newer prompt (Q).
    vi.resetModules()
    {
      const p1 = highEntropyText(200_000, 0x13572468)
      const p2 = highEntropyText(200_000, 0x24681357)
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44534-size-pressure-host'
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
            return { id: 'req-1', ok: false, error: { code: 'internal_error', message: 'Failed' } }
          })
        ).rejects.toThrow()

        const d2 = makeDraft({ prompt: p2, grace: '720' })
        s1.session.saveAutomationEditorDraft(s1.draftKey(), {
          name: d2.name,
          prompt: d2.prompt,
          agentId: d2.agentId,
          setupId: d2.setupId
        })
        await expect(
          submitWith(s1, d2, async () => {
            throw s1.session.markRpcDeliveryUnknown(new Error('lost reply'))
          })
        ).rejects.toThrow()

        s1.session.flushPendingDraftRow(s1.draftKey())
        await s1.session.loadAutomationEditorDraft(s1.draftKey())
        const shrunkSent = readObjectField(
          decodeDeviceStoreValue(backing.get(`draft:${storeKeyOf(hostId)}`)!),
          'sent'
        )
        expect(readObjectField(shrunkSent, 'firstForm')).toBeUndefined()
        expect(readStringField(readObjectField(shrunkSent, 'form'), 'prompt')).toBe(p2)
      } finally {
        await s1.unmount()
      }

      const snapshot = new Map(backing)
      vi.resetModules()
      const s2 = await mountAttempt(hostId, new Map(snapshot), {
        rows: [makeRow(key, { prompt: p2, missedRunGraceMinutes: 60 })],
        creating: true
      })
      try {
        expect(s2.reconciled).toHaveLength(1)
        expect(s2.reconciled[0]?.initialDraft).toBeUndefined()
      } finally {
        await s2.unmount()
      }

      vi.resetModules()
      const s3 = await mountAttempt(hostId, new Map(snapshot), {
        rows: [makeRow(key, { prompt: 'Computer edited prompt', missedRunGraceMinutes: 720 })],
        creating: true
      })
      try {
        expect(s3.reconciled).toHaveLength(1)
        expect(s3.reconciled[0]?.initialDraft).toBeUndefined()
      } finally {
        await s3.unmount()
      }
    }

    // Subcase C: 11-try prompt path (distinct names, same prompt P) + computer edits prompt P -> Q.
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44534-11-try-prompt-host'
      let key = ''
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        for (let i = 1; i <= 11; i += 1) {
          const d = makeDraft({ name: `Name ${i}`, prompt: 'Shared prompt P' })
          s1.session.saveAutomationEditorDraft(s1.draftKey(), {
            name: d.name,
            prompt: d.prompt,
            agentId: d.agentId,
            setupId: d.setupId
          })
          await expect(
            submitWith(s1, d, async (_m, params) => {
              key = readStringField(params, 'creationKey') ?? ''
              if (i < 11) {
                return {
                  id: `req-${i}`,
                  ok: false,
                  error: { code: 'internal_error', message: 'Failed' }
                }
              }
              throw s1.session.markRpcDeliveryUnknown(new Error('lost reply'))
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
        rows: [makeRow(key, { name: 'Name 11', prompt: 'Computer prompt Q' })],
        creating: true
      })
      try {
        expect(s2.reconciled).toHaveLength(1)
        expect(s2.reconciled[0]?.initialDraft).toBeUndefined()
      } finally {
        await s2.unmount()
      }
    }

    // Subcase D: genuine reconciled prompt change against a computer-edited host seeds text starts
    // from the matched sent form (including shrunk trimmedForms) so SavedTextChanged warns immediately.
    vi.resetModules()
    {
      const p1 = highEntropyText(290_000, 0x55aa55aa)
      const p2 = highEntropyText(290_000, 0xaa55aa55)
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44534-text-starts-host'
      let key = ''
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        const d1 = makeDraft({ prompt: p1 })
        s1.session.saveAutomationEditorDraft(s1.draftKey(), {
          name: d1.name,
          prompt: d1.prompt,
          agentId: d1.agentId,
          setupId: d1.setupId
        })
        await expect(
          submitWith(s1, d1, async (_m, params) => {
            key = readStringField(params, 'creationKey') ?? ''
            throw s1.session.markRpcDeliveryUnknown(new Error('lost reply'))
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

      vi.resetModules()
      const computerRow = makeRow(key, { prompt: 'Computer edited prompt Q' })
      const s2 = await mountAttempt(hostId, backing, { rows: [computerRow], creating: true })
      let reconciledDraft: AutomationDraft | undefined
      let reconciledStarts: { name?: string; prompt?: string } | undefined
      try {
        expect(s2.reconciled).toHaveLength(1)
        reconciledDraft = s2.reconciled[0]?.initialDraft
        reconciledStarts = s2.reconciled[0]?.initialTextStarts
        expect(reconciledDraft?.prompt).toBe(p2)
        expect(reconciledStarts?.prompt).toBe(draftTextHash(p1))
      } finally {
        await s2.unmount()
      }

      vi.resetModules()
      const editorSession = await bootSession(new Map<string, string | null>())
      const { useAutomationEditorDraft } = await import('./use-automation-editor-draft')
      const editKey = editorSession.automationEditorDraftKey(hostId, undefined, 'auto-1')
      let formApi!: ReturnType<typeof useAutomationEditorDraft>
      function Harness() {
        formApi = useAutomationEditorDraft(
          editKey,
          () => makeDraft({ prompt: 'Computer edited prompt Q' }),
          reconciledDraft,
          reconciledStarts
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
          formApi.rebase(makeDraft({ prompt: 'Computer edited prompt Q' }))
          await flushMicrotasks()
        })
        expect(formApi.draft.prompt).toBe(p2)
        expect(formApi.savedTextChanged('prompt')).toBe(true)
      } finally {
        await act(async () => renderer.unmount())
      }
    }
  })
})
