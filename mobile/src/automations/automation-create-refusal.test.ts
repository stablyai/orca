// @vitest-environment happy-dom
import { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY } from '#shared/automations/automation-runtime-capabilities'
import {
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../device-store/device-store-value-codec'
import { draftTextHash } from '../drafts/durable-draft-rows'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { AutomationDraft } from './automation-draft'
import {
  SETUP_ID,
  TARGETS,
  UNTOUCHED,
  highEntropyText,
  makeDraft,
  makeRow,
  makeRpcClient,
  mountAttempt,
  readObjectField,
  readStringField,
  storeKeyOf
} from './use-automation-create-attempt.test-fixture'

afterEach(() => {
  vi.useRealTimers()
  vi.resetModules()
})

const saveDraft = (
  m: Awaited<ReturnType<typeof mountAttempt>>,
  d: Pick<AutomationDraft, 'name' | 'prompt'>
) =>
  m.session.saveAutomationEditorDraft(m.draftKey(), {
    name: d.name,
    prompt: d.prompt,
    agentId: 'claude',
    setupId: SETUP_ID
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

describe('automation create definitive refusal regressions', () => {
  it('STA-44613: excludes definitively refused attempts on 11-try overflow and size-pressure paths so local edits cannot vanish', async () => {
    // Subcase A: 10 definitively refused attempts (N1/P1..N10/P10), 11th (N11/P11) lost reply,
    // user retypes N2/P2 locally, computer edits saved automation to N2/R -> P2 must survive.
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44613-11-try-host'
      let key = ''
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        for (let i = 1; i <= 11; i += 1) {
          const d = makeDraft({ name: `N${i}`, prompt: `P${i}` })
          saveDraft(s1, d)
          await expect(
            submitWith(s1, d, async (_m, params) => {
              key = readStringField(params, 'creationKey') ?? ''
              if (i < 11) {
                return {
                  id: `req-${i}`,
                  ok: false,
                  error: { code: 'forbidden', message: 'Denied' }
                }
              }
              throw s1.session.markRpcDeliveryUnknown(new Error('lost reply'))
            })
          ).rejects.toThrow()
        }
        saveDraft(s1, { name: 'N2', prompt: 'P2' })
        s1.session.flushPendingDraftRow(s1.draftKey())
        await s1.session.loadAutomationEditorDraft(s1.draftKey())
      } finally {
        await s1.unmount()
      }

      const persistedSent = readObjectField(
        decodeDeviceStoreValue(backing.get(`draft:${storeKeyOf(hostId)}`)!),
        'sent'
      )

      vi.resetModules()
      const s2 = await mountAttempt(hostId, backing, {
        rows: [makeRow(key, { name: 'N2', prompt: 'R' })],
        creating: false
      })
      try {
        expect(backing.get(`draft:${storeKeyOf(hostId)}`)).toBeTruthy()
        await s2.update({ creating: true })
        expect(s2.reconciled).toHaveLength(1)
        expect(s2.reconciled[0]?.initialDraft).toMatchObject({ name: 'N2', prompt: 'P2' })
        expect(s2.reconciled[0]?.initialTextStarts?.prompt).toBe(draftTextHash('P11'))
      } finally {
        await s2.unmount()
      }
      expect(readObjectField(persistedSent, 'firstForm')).toBeUndefined()
      expect(readObjectField(persistedSent, 'priorForms')).toBeUndefined()
      expect(readObjectField(persistedSent, 'trimmedForms')).toBeUndefined()
    }

    // Subcase B: size-pressure variant (large prompt definitively refused, second large prompt lost reply,
    // user retypes first name/prompt locally, computer edits saved automation to first name + R).
    vi.resetModules()
    {
      const p1 = highEntropyText(200_000, 0x10203040)
      const p2 = highEntropyText(200_000, 0x40302010)
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44613-size-pressure-host'
      let key = ''
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        const d1 = makeDraft({ name: 'Refused name', prompt: p1 })
        saveDraft(s1, d1)
        await expect(
          submitWith(s1, d1, async () => ({
            id: 'req-1',
            ok: false,
            error: { code: 'automation_destination_invalid', message: 'Invalid destination' }
          }))
        ).rejects.toThrow()

        const d2 = makeDraft({ name: 'Accepted name', prompt: p2 })
        saveDraft(s1, d2)
        await expect(
          submitWith(s1, d2, async (_m, params) => {
            key = readStringField(params, 'creationKey') ?? ''
            throw s1.session.markRpcDeliveryUnknown(new Error('lost reply'))
          })
        ).rejects.toThrow()

        saveDraft(s1, { name: 'Refused name', prompt: p1 })
        s1.session.flushPendingDraftRow(s1.draftKey())
        await s1.session.loadAutomationEditorDraft(s1.draftKey())
      } finally {
        await s1.unmount()
      }

      vi.resetModules()
      const s2 = await mountAttempt(hostId, backing, {
        rows: [makeRow(key, { name: 'Refused name', prompt: 'Computer prompt R' })],
        creating: true
      })
      try {
        expect(s2.reconciled).toHaveLength(1)
        expect(s2.reconciled[0]?.initialDraft).toMatchObject({
          name: 'Refused name',
          prompt: p1
        })
      } finally {
        await s2.unmount()
      }
    }
  })

  it('STA-44613: preserves earlier ambiguous attempts across definitive refusals, pre-send failures, restarts, and lost-reply retries', async () => {
    // Subcase A: ambiguous error -> definitive refusal -> pre-send failure -> lost reply
    // retains ambiguous attempts 1 and 4 under the same creationKey while excluding 2 and 3.
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44613-mixed-history-host'
      const keys: string[] = []
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        const d1 = makeDraft({ name: 'N1', prompt: 'P1' })
        saveDraft(s1, d1)
        await expect(
          submitWith(s1, d1, async (_m, params) => {
            keys.push(readStringField(params, 'creationKey') ?? '')
            return { id: 'req-1', ok: false, error: { code: 'internal_error', message: 'Boom' } }
          })
        ).rejects.toThrow()

        const d2 = makeDraft({ name: 'N2', prompt: 'P2' })
        saveDraft(s1, d2)
        await expect(
          submitWith(s1, d2, async (_m, params) => {
            keys.push(readStringField(params, 'creationKey') ?? '')
            return { id: 'req-2', ok: false, error: { code: 'forbidden', message: 'Denied' } }
          })
        ).rejects.toThrow()

        const d3 = makeDraft({ name: 'N3', prompt: 'P3' })
        saveDraft(s1, d3)
        await expect(
          submitWith(s1, d3, async (_m, params) => {
            keys.push(readStringField(params, 'creationKey') ?? '')
            throw new Error('Disconnected before send')
          })
        ).rejects.toThrow('Disconnected before send')

        const d4 = makeDraft({ name: 'N4', prompt: 'P4' })
        saveDraft(s1, d4)
        await expect(
          submitWith(s1, d4, async (_m, params) => {
            keys.push(readStringField(params, 'creationKey') ?? '')
            throw s1.session.markRpcDeliveryUnknown(new Error('lost reply'))
          })
        ).rejects.toThrow()

        expect(new Set(keys).size).toBe(1)
        saveDraft(s1, { name: 'N2', prompt: 'P2' })
        s1.session.flushPendingDraftRow(s1.draftKey())
        await s1.session.loadAutomationEditorDraft(s1.draftKey())
      } finally {
        await s1.unmount()
      }

      const persistedSent = readObjectField(
        decodeDeviceStoreValue(backing.get(`draft:${storeKeyOf(hostId)}`)!),
        'sent'
      )
      expect(readStringField(readObjectField(persistedSent, 'firstForm'), 'prompt')).toBe('P1')
      expect(readStringField(readObjectField(persistedSent, 'form'), 'prompt')).toBe('P4')
      expect(readObjectField(persistedSent, 'priorForms')).toBeUndefined()

      vi.resetModules()
      const s2 = await mountAttempt(hostId, backing, {
        rows: [makeRow(keys[0]!, { name: 'N2', prompt: 'R' })],
        creating: true
      })
      try {
        expect(s2.reconciled).toHaveLength(1)
        expect(s2.reconciled[0]?.initialDraft).toMatchObject({ name: 'N2', prompt: 'P2' })
      } finally {
        await s2.unmount()
      }
    }

    // Subcase B: resumed after restart from an ambiguous attempt, a definitively refused retry
    // rolls back to the loaded sent state while preserving newer local edits.
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44613-resumed-refusal-host'
      let key = ''
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        const d1 = makeDraft({ name: 'N1', prompt: 'P1' })
        saveDraft(s1, d1)
        await expect(
          submitWith(s1, d1, async (_m, params) => {
            key = readStringField(params, 'creationKey') ?? ''
            throw s1.session.markRpcDeliveryUnknown(new Error('lost reply'))
          })
        ).rejects.toThrow()
      } finally {
        await s1.unmount()
      }

      vi.resetModules()
      const s2 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        const d2 = makeDraft({ name: 'N2', prompt: 'P2' })
        saveDraft(s2, d2)
        await expect(
          submitWith(s2, d2, async (_m, params) => {
            expect(readStringField(params, 'creationKey')).toBe(key)
            // User edits while the request is in flight.
            saveDraft(s2, { name: 'N2', prompt: 'P2 edited in flight' })
            return { id: 'req-2', ok: false, error: { code: 'forbidden', message: 'Denied' } }
          })
        ).rejects.toThrow()

        const persisted = decodeDeviceStoreValue(backing.get(`draft:${storeKeyOf(hostId)}`)!)
        const persistedSent = readObjectField(persisted, 'sent')
        expect(readStringField(persisted, 'prompt')).toBe('P2 edited in flight')
        expect(readStringField(persistedSent, 'creationKey')).toBe(key)
        expect(readStringField(readObjectField(persistedSent, 'form'), 'prompt')).toBe('P1')
        expect(readObjectField(persistedSent, 'firstForm')).toBeUndefined()
      } finally {
        await s2.unmount()
      }
    }

    // Subcase C: a same-session retry of a lost-reply attempt that then gets forbidden must NOT
    // roll back the earlier ambiguous attempt (which may already have saved on the host).
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44613-lost-then-forbidden-host'
      let key = ''
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        const d1 = makeDraft({ name: 'N1', prompt: 'P1' })
        saveDraft(s1, d1)
        await expect(
          submitWith(s1, d1, async (_m, params) => {
            key = readStringField(params, 'creationKey') ?? ''
            throw s1.session.markRpcDeliveryUnknown(new Error('lost reply'))
          })
        ).rejects.toThrow()

        await expect(
          submitWith(s1, d1, async () => ({
            id: 'req-2',
            ok: false,
            error: { code: 'forbidden', message: 'Denied after save' }
          }))
        ).rejects.toThrow()

        const persistedSent = readObjectField(
          decodeDeviceStoreValue(backing.get(`draft:${storeKeyOf(hostId)}`)!),
          'sent'
        )
        expect(readStringField(persistedSent, 'creationKey')).toBe(key)
        expect(readStringField(readObjectField(persistedSent, 'form'), 'prompt')).toBe('P1')
      } finally {
        await s1.unmount()
      }
    }

    // Subcase D: confirmed pre-send failure and definitive refusal still roll back when authority changes
    // (e.g. socket disconnects and increments epoch before sendRequest rejects or responds).
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44613-authority-flip-host'
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        const d1 = makeDraft({ name: 'N1', prompt: 'P1' })
        saveDraft(s1, d1)
        let stillCurrent = true
        await expect(
          s1.api().submit(
            makeRpcClient(async () => {
              stillCurrent = false
              throw new Error('Not connected: automation.create')
            }),
            d1,
            UNTOUCHED,
            TARGETS,
            [AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY],
            () => stillCurrent
          )
        ).rejects.toThrow()
        const afterPreSend = decodeDeviceStoreValue(backing.get(`draft:${storeKeyOf(hostId)}`)!)
        expect(readObjectField(afterPreSend, 'sent')).toBeUndefined()

        const d2 = makeDraft({ name: 'N2', prompt: 'P2' })
        saveDraft(s1, d2)
        stillCurrent = true
        await expect(
          s1.api().submit(
            makeRpcClient(async () => {
              stillCurrent = false
              return { id: 'req-2', ok: false, error: { code: 'forbidden', message: 'Denied' } }
            }),
            d2,
            UNTOUCHED,
            TARGETS,
            [AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY],
            () => stillCurrent
          )
        ).rejects.toThrow()
        const afterRefusal = decodeDeviceStoreValue(backing.get(`draft:${storeKeyOf(hostId)}`)!)
        expect(readObjectField(afterRefusal, 'sent')).toBeUndefined()
      } finally {
        await s1.unmount()
      }
    }

    // Subcase E: a list refresh landing while a retry under an existingKey is in flight must not
    // score the pending (about-to-be-refused) retry and silently delete the user's local prompt.
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44613-inflight-retry-reconcile-host'
      let key = ''
      const s1 = await mountAttempt(hostId, backing, { rows: [], creating: true })
      try {
        const d1 = makeDraft({ name: 'N1', prompt: 'P1' })
        saveDraft(s1, d1)
        await expect(
          submitWith(s1, d1, async (_m, params) => {
            key = readStringField(params, 'creationKey') ?? ''
            return { id: 'req-1', ok: false, error: { code: 'internal_error', message: 'Boom' } }
          })
        ).rejects.toThrow()

        const d2 = makeDraft({ name: 'N2', prompt: 'P2' })
        s1.api().observeDraft(d2)
        saveDraft(s1, d2)
        let releaseRefusal!: () => void
        const refusalReady = new Promise<void>((resolve) => {
          releaseRefusal = resolve
        })
        const retryPromise = submitWith(s1, d2, async () => {
          await refusalReady
          return { id: 'req-2', ok: false, error: { code: 'forbidden', message: 'Denied' } }
        })
        // Wait for keepSentAutomation + request start, then deliver a list update matching N2/R.
        await Promise.resolve()
        await Promise.resolve()
        await s1.update({ rows: [makeRow(key, { name: 'N2', prompt: 'R' })] })
        expect(s1.reconciled).toHaveLength(0)

        await act(async () => {
          releaseRefusal()
          await expect(retryPromise).rejects.toThrow()
        })
        await s1.update({})
        expect(s1.reconciled).toHaveLength(1)
        expect(s1.reconciled[0]?.initialDraft).toMatchObject({ name: 'N2', prompt: 'P2' })
      } finally {
        await s1.unmount()
      }
    }

    // Subcase F: another page editing the draft while a create is in flight keeps sent identity so
    // a definitive refusal still rolls back sent while preserving the other page's prompt edit.
    vi.resetModules()
    {
      const backing = new Map<string, string | null>()
      const hostId = 'sta-44613-shared-page-edit-host'
      let notifyPages: ((writing: boolean) => void) | undefined
      const s1 = await mountAttempt(
        hostId,
        backing,
        { rows: [], creating: true },
        { followOtherPages: (listener) => void (notifyPages = listener) }
      )
      try {
        const d1 = makeDraft({ name: 'N1', prompt: 'P1' })
        saveDraft(s1, d1)
        await expect(
          submitWith(s1, d1, async () => {
            const current = decodeDeviceStoreValue(backing.get(`draft:${storeKeyOf(hostId)}`)!)
            backing.set(
              `draft:${storeKeyOf(hostId)}`,
              encodeDeviceStoreValue(
                current && typeof current === 'object'
                  ? { ...current, prompt: 'Edited by other page' }
                  : null
              )
            )
            notifyPages?.(false)
            await s1.session.loadAutomationEditorDraft(s1.draftKey())
            return { id: 'req-1', ok: false, error: { code: 'forbidden', message: 'Denied' } }
          })
        ).rejects.toThrow()

        const persisted = decodeDeviceStoreValue(backing.get(`draft:${storeKeyOf(hostId)}`)!)
        expect(readStringField(persisted, 'prompt')).toBe('Edited by other page')
        expect(readObjectField(persisted, 'sent')).toBeUndefined()
      } finally {
        await s1.unmount()
      }
    }
  })
})
