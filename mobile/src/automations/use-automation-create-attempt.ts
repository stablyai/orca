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
  isAutomationEditorDraftClosed,
  keepSentAutomation,
  loadAutomationEditorDraft,
  loadSentAutomation,
  readAutomationEditorDraft,
  readSentAutomation
} from './automation-editor-draft-row'

type SubmittedAutomationCreate = {
  params: ReturnType<typeof automationCreateParams>
  draft: AutomationDraft
  /** Under a key saved by an earlier attempt: the computer may have made the form as it was then. */
  resumed: boolean
  affirmed?: boolean
  /** Not made, as far as the computer said: the next send takes the form as it is then, under the same key. */
  refused?: boolean
  /** The form of the first send under this key. */
  firstDraft: AutomationDraft
  replyId?: string
}

/** What the form holds that was neither sent nor is on the computer. */
function editsSinceSent(
  current: AutomationDraft,
  sent: AutomationDraft,
  first: AutomationDraft,
  saved: AutomationDraft
): Partial<AutomationDraft> {
  const savedEntries = new Map(Object.entries(saved))
  let sentEntries = new Map(Object.entries(sent))
  // Saved although its answer was lost or refused it, the first send is what the computer has.
  const firstEntries = Object.entries(first)
  if (
    firstEntries.some(
      ([key, value]) => value !== sentEntries.get(key) && value === savedEntries.get(key)
    )
  ) {
    sentEntries = new Map(firstEntries)
  }
  if (current.name.trim() === saved.name) {
    // Saved without the spaces around it, which are no edit.
    sentEntries.set('name', current.name)
  }
  return Object.fromEntries(
    Object.entries(current).filter(
      ([key, value]) =>
        key !== 'targetEdited' &&
        key !== 'setupDecisionEdited' &&
        value !== sentEntries.get(key) &&
        value !== savedEntries.get(key)
    )
  )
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
    const sent = submitted ? undefined : readSentAutomation(formKey)
    const sentDraft = submitted?.draft ?? sent?.form
    if (!sentDraft || (submitted && !creating) || !isCurrentSnapshot()) {
      return
    }
    const creationKey = (submitted?.params ?? sent)?.creationKey
    const saved = rows.find((entry) =>
      creationKey
        ? entry.automation.creationKey === creationKey
        : entry.automation.id === submitted?.replyId
    )
    if (!saved) {
      return
    }
    const baseline = newAutomationDraft(saved.automation)
    // The saved edits, not the form on screen, which may not show them yet.
    const current = sent
      ? { ...sent.untouched, ...readAutomationEditorDraft(formKey) }
      : (latestDraft.current ?? sentDraft)
    const changes = editsSinceSent(current, sentDraft, submitted?.firstDraft ?? sentDraft, baseline)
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
      untouched: AutomationDraft,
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
      // The list can settle the form while its saved copy is read or written.
      const stillUnsent = () => sameAuthority() && !isAutomationEditorDraftClosed(formKey)
      const prepared = firstSubmission && prepare ? await prepare() : draft
      const kept = attempt.current ? undefined : await loadSentAutomation(formKey)
      if (!prepared || !stillUnsent()) {
        return
      }
      const submitted: SubmittedAutomationCreate = (refused ? null : attempt.current) ?? {
        params: automationCreateParams(
          prepared,
          targets,
          // The key of this form's last send: had that been made after all, this can't make a second.
          refused?.params.creationKey ??
            kept?.creationKey ??
            (capabilities.includes(AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY)
              ? randomV4Uuid()
              : undefined)
        ),
        draft: { ...draft },
        resumed: refused?.resumed ?? kept !== undefined,
        firstDraft: refused?.firstDraft ?? kept?.form ?? { ...draft }
      }
      if (submitted.params.creationKey) {
        await keepSentAutomation(formKey, {
          creationKey: submitted.params.creationKey,
          form: submitted.firstDraft,
          untouched: { ...untouched }
        })
        if (!stillUnsent()) {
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
