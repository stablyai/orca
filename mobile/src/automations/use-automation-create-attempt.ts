import { useCallback, useEffect, useEffectEvent, useRef } from 'react'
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
import {
  discardAutomationEditorDraft,
  keepAutomationCreationKey,
  loadAutomationEditorDraft,
  readAutomationCreationKey,
  readAutomationEditorDraft
} from './automation-editor-draft-row'

type SubmittedAutomationCreate = {
  params: ReturnType<typeof automationCreateParams>
  draft: AutomationDraft
  /** Under a key from before the app was closed: the computer may have made the form as it was then. */
  resumed: boolean
  affirmed?: boolean
  /** Not made, as far as the computer said: the next send takes the form as it is then, under the same key. */
  refused?: boolean
  /** The form of the first send under this key that was refused. */
  refusedDraft?: AutomationDraft
  replyId?: string
}

/** Set back to these after sending, a field is no saved edit but still a change. */
function resettableFields() {
  const { rrule, baseBranch, reuseSession, precheckCommand, precheckTimeout, grace } =
    newAutomationDraft()
  return { rrule, baseBranch, reuseSession, precheckCommand, precheckTimeout, grace }
}

export function useAutomationCreateAttempt(
  rows: readonly MobileAutomationRow[],
  creating: boolean,
  onReconcile: (row: MobileAutomationRow, initialDraft?: AutomationDraft) => void,
  isCurrentSnapshot: () => boolean,
  // The form's saved copy: once the host holds the create, it must not bring it back for a second one.
  formKey: string
) {
  const attempt = useRef<SubmittedAutomationCreate | null>(null)
  const latestDraft = useRef<AutomationDraft | null>(null)
  const observeDraft = useCallback((draft: AutomationDraft) => {
    latestDraft.current = draft
  }, [])
  const reconcile = useEffectEvent(() => {
    const submitted = attempt.current
    const creationKey = submitted
      ? submitted.params.creationKey
      : readAutomationCreationKey(formKey)
    if (!(submitted ? creating : creationKey) || !isCurrentSnapshot()) {
      return
    }
    const saved = rows.find((entry) =>
      creationKey
        ? entry.automation.creationKey === creationKey
        : entry.automation.id === submitted?.replyId
    )
    if (!saved) {
      return
    }
    const baseline = newAutomationDraft(saved.automation)
    // What was sent before the app was closed is unknown, and the computer fills in untouched fields itself.
    const current =
      submitted && !submitted.resumed
        ? (latestDraft.current ?? submitted.draft)
        : { ...baseline, ...resettableFields(), ...readAutomationEditorDraft(formKey) }
    const changes: Partial<AutomationDraft> = {}
    const savedEntries = new Map(Object.entries(baseline))
    let submittedEntries = new Map(
      submitted && !submitted.resumed ? Object.entries(submitted.draft) : savedEntries
    )
    if (current.name.trim() === baseline.name) {
      // Saved without the spaces around it, which are no edit.
      submittedEntries.set('name', current.name)
    }
    // Refused after it was saved, the first send is what the computer has, without the edits since.
    const refusedEntries = Object.entries(submitted?.refusedDraft ?? {})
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
    const changed = Object.keys(changes).length > 0
    // Edits made since stay in the closed form until it is opened.
    if (!creating && changed) {
      return
    }
    if (submitted) {
      submitted.affirmed = true
    }
    attempt.current = null
    discardAutomationEditorDraft(formKey)
    if (creating) {
      onReconcile(saved, changed ? { ...baseline, ...changes } : undefined)
    }
  })
  useEffect(() => {
    reconcile()
  }, [rows, creating, onReconcile, isCurrentSnapshot])
  useEffect(() => {
    let shown = true
    void loadAutomationEditorDraft(formKey).then(() => {
      if (shown) {
        reconcile()
      }
    })
    return () => {
      shown = false
    }
  }, [formKey])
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
      const keptKey = attempt.current ? undefined : readAutomationCreationKey(formKey)
      const submitted: SubmittedAutomationCreate = (refused ? null : attempt.current) ?? {
        params: automationCreateParams(
          prepared,
          targets,
          // The key of this form's last send: had that been made after all, this can't make a second.
          refused?.params.creationKey ??
            keptKey ??
            (capabilities.includes(AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY)
              ? randomV4Uuid()
              : undefined)
        ),
        draft: { ...draft },
        resumed: refused?.resumed ?? keptKey !== undefined,
        refusedDraft: refused?.refusedDraft ?? refused?.draft
      }
      if (submitted.params.creationKey) {
        await keepAutomationCreationKey(formKey, submitted.params.creationKey)
        if (!sameAuthority()) {
          return
        }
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
      // A resumed form may hold edits the computer's answer lacks; the list settles it.
      if (!submitted.resumed) {
        discardAutomationEditorDraft(formKey)
      }
    }
  }
}
