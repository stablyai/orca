import { useCallback, useEffect, useRef } from 'react'
import { AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY } from '#shared/automations/automation-runtime-capabilities'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileAutomationRow } from './automation-reply-schema'
import { automationCreateWrite } from './automation-operations'
import { AUTOMATION_OUTCOME_UNKNOWN } from './automation-error'
import {
  automationCreateParams,
  newAutomationDraft,
  type AutomationDraft
} from './automation-draft'
import type { AutomationTargets } from './automation-target-inventory'

type SubmittedAutomationCreate = {
  params: ReturnType<typeof automationCreateParams>
  draft: AutomationDraft
  affirmed?: boolean
  /** Not made, as far as the computer said: the next send takes the form as it is then, under the same key. */
  refused?: boolean
  /** The form of the first send under this key that was refused. */
  refusedDraft?: AutomationDraft
  replyId?: string
}

export function useAutomationCreateAttempt(
  rows: readonly MobileAutomationRow[],
  creating: boolean,
  onReconcile: (row: MobileAutomationRow, initialDraft?: AutomationDraft) => void,
  isCurrentSnapshot: () => boolean,
  // The host holds the create, so the form's saved copy must not bring it back for a second one.
  onCreated: () => void
) {
  const attempt = useRef<SubmittedAutomationCreate | null>(null)
  const latestDraft = useRef<AutomationDraft | null>(null)
  const observeDraft = useCallback((draft: AutomationDraft) => {
    latestDraft.current = draft
  }, [])
  useEffect(() => {
    const submitted = attempt.current
    if (!submitted || !creating || !isCurrentSnapshot()) {
      return
    }
    const saved = rows.find((entry) =>
      submitted.params.creationKey
        ? entry.automation.creationKey === submitted.params.creationKey
        : entry.automation.id === submitted.replyId
    )
    if (!saved) {
      return
    }
    const current = latestDraft.current ?? submitted.draft
    const baseline = newAutomationDraft(saved.automation)
    const changes: Partial<AutomationDraft> = {}
    const savedEntries = new Map(Object.entries(baseline))
    let submittedEntries = new Map(Object.entries(submitted.draft))
    // Refused after it was saved, the first send is what the computer has, without the edits since.
    const refusedEntries = Object.entries(submitted.refusedDraft ?? {})
    if (
      refusedEntries.some(
        ([key, value]) => value !== submittedEntries.get(key) && value === savedEntries.get(key)
      )
    ) {
      submittedEntries = new Map(refusedEntries)
    }
    for (const [key, value] of Object.entries(current)) {
      if (
        key !== 'targetEdited' &&
        key !== 'setupDecisionEdited' &&
        value !== submittedEntries.get(key)
      ) {
        Object.assign(changes, { [key]: value })
      }
    }
    submitted.affirmed = true
    attempt.current = null
    onCreated()
    onReconcile(saved, Object.keys(changes).length ? { ...baseline, ...changes } : undefined)
  }, [rows, creating, onReconcile, isCurrentSnapshot, onCreated])
  return {
    observeDraft,
    reset: () => {
      attempt.current = null
      latestDraft.current = null
    },
    submit: async (
      client: RpcClient,
      draft: AutomationDraft,
      targets: AutomationTargets,
      capabilities: readonly string[],
      current: () => boolean,
      prepare?: () => Promise<AutomationDraft | null>
    ) => {
      if (attempt.current?.affirmed) {
        return
      }
      if (attempt.current && !attempt.current.params.creationKey) {
        throw new Error(AUTOMATION_OUTCOME_UNKNOWN)
      }
      const refused = attempt.current?.refused ? attempt.current : null
      const firstSubmission = attempt.current === refused
      const generation = client.getGeneration?.()
      const sameAuthority = () => current() && generation === client.getGeneration?.()
      const prepared = firstSubmission && prepare ? await prepare() : draft
      if (!prepared || !sameAuthority()) {
        return
      }
      const submitted: SubmittedAutomationCreate = (refused ? null : attempt.current) ?? {
        params: automationCreateParams(
          prepared,
          targets,
          // The refused one's key: had it been made after all, this can't make a second.
          refused?.params.creationKey ??
            (capabilities.includes(AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY)
              ? randomV4Uuid()
              : undefined)
        ),
        draft: { ...draft },
        refusedDraft: refused?.refusedDraft ?? refused?.draft
      }
      attempt.current = submitted
      const notMade = () => {
        if (submitted.params.creationKey) {
          submitted.refused = true
        } else {
          attempt.current = null
        }
      }
      const sameAttempt = () => attempt.current === submitted && sameAuthority()
      let response: RpcResponse
      try {
        response = await automationCreateWrite.request(client, submitted.params, {
          failWhenDisconnected: true
        })
      } catch (failure) {
        if (submitted.affirmed && sameAuthority()) {
          return
        }
        if (firstSubmission && !isRpcDeliveryUnknown(failure) && sameAttempt()) {
          notMade()
          throw failure
        }
        throw new Error(AUTOMATION_OUTCOME_UNKNOWN)
      }
      if (!sameAuthority()) {
        throw new Error(AUTOMATION_OUTCOME_UNKNOWN)
      }
      if (submitted.affirmed) {
        return
      }
      if (
        !response.ok &&
        // Without a key, only a refusal that can't come after the save is safe to send again.
        (submitted.params.creationKey ||
          [
            'forbidden',
            'method_not_found',
            'method_not_supported',
            'invalid_argument',
            'automation_destination_invalid',
            'selector_not_found',
            'selector_ambiguous'
          ].includes(response.error.code))
      ) {
        notMade()
        automationCreateWrite.interpret(response)
      }
      try {
        submitted.replyId = automationCreateWrite.interpret(response).automation.id
      } catch {
        throw new Error(AUTOMATION_OUTCOME_UNKNOWN)
      }
      submitted.affirmed = true
      onCreated()
    }
  }
}
