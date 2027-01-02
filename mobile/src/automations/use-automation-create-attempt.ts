import { useCallback, useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react'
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
  automationDraftChanged,
  newAutomationDraft,
  type AutomationDraft,
  type TrimmedSentForm
} from './automation-draft'
import type { AutomationTargets } from './automation-target-inventory'
import {
  discardAutomationEditorDraft,
  isAutomationEditorDraftClosed,
  keepSentAutomation,
  loadAutomationEditorDraft,
  loadAutomationEditorDraftEdits,
  loadSentAutomation,
  mergeTrimmedSentForms,
  readAutomationEditorDraft,
  readSentAutomation
} from './automation-editor-draft-row'
import type { TextStarts } from './automation-text-starts'
import {
  createDraftConflict,
  draftEditsConflict,
  existingEditsRelativeTo,
  mergeReconciledDraft,
  priorDraftsForRetry,
  reconcileSentChanges,
  type AutomationCreateDraftConflict
} from './automation-create-reconcile'

export type { AutomationCreateDraftConflict } from './automation-create-reconcile'

const DEFINITIVE_CREATE_REFUSAL_CODES = new Set([
  'forbidden',
  'method_not_found',
  'method_not_supported',
  'invalid_argument',
  'automation_destination_invalid',
  'selector_not_found',
  'selector_ambiguous'
])

function isRefusedCreateResponse(response: RpcResponse, hasCreationKey: boolean): boolean {
  return (
    !response.ok &&
    // Without a key, only a refusal that can't come after the save is safe to send again.
    (hasCreationKey || DEFINITIVE_CREATE_REFUSAL_CODES.has(response.error.code))
  )
}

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
  /** Earlier sent forms under this key (first + intermediate retries). */
  priorDrafts: AutomationDraft[]
  /** Earlier sent history was trimmed to fit device storage. */
  historyTrimmed?: boolean
  /** Bounded field-hash digests of trimmed or overflowed sent forms. */
  trimmedForms?: TrimmedSentForm[]
  /** Even trimmed form digests had to be dropped under the device-storage cap. */
  digestsLost?: boolean
  replyId?: string
}

type PendingCreate = {
  submitted: SubmittedAutomationCreate | null
  creationKey: string
  saved: MobileAutomationRow
  baseline: AutomationDraft
  changes: Partial<AutomationDraft>
  textStarts: TextStarts
  changed: boolean
}

function resolvePendingCreate(
  rows: readonly MobileAutomationRow[],
  creating: boolean,
  isCurrentSnapshot: () => boolean,
  formKey: string,
  submitted: SubmittedAutomationCreate | null,
  latestDraft: AutomationDraft | null
): PendingCreate | null {
  const sent = submitted ? undefined : readSentAutomation(formKey)
  if ((!submitted && !sent) || (submitted && !creating) || !isCurrentSnapshot()) {
    return null
  }
  const creationKey = (submitted?.params ?? sent)?.creationKey
  const saved = rows.find((entry) =>
    creationKey
      ? entry.automation.creationKey === creationKey
      : entry.automation.id === submitted?.replyId
  )
  if (!saved) {
    return null
  }
  const baseline = newAutomationDraft(saved.automation)
  const edits = readAutomationEditorDraft(formKey)
  // The saved edits, not the form on screen, which may not show them yet.
  const current = sent ? { ...sent.untouched, ...edits } : (latestDraft ?? submitted!.draft)
  const { changes, textStarts } = reconcileSentChanges(current, baseline, {
    sentDraft: submitted?.draft ?? sent?.form,
    priors: submitted
      ? submitted.priorDrafts
      : [...(sent?.firstForm ? [sent.firstForm] : []), ...(sent?.priorForms ?? [])],
    trimmedForms: submitted?.trimmedForms ?? sent?.trimmedForms,
    edits,
    trimmed: Boolean(submitted?.historyTrimmed || sent?.trimmed),
    digestsLost: Boolean(submitted?.digestsLost || sent?.digestsLost)
  })
  return {
    submitted,
    creationKey: creationKey ?? saved.automation.id,
    saved,
    baseline,
    changes,
    textStarts,
    changed: Object.keys(changes).length > 0
  }
}

function buildSubmittedCreate(options: {
  refused: SubmittedAutomationCreate | null
  kept: Awaited<ReturnType<typeof loadSentAutomation>>
  prepared: AutomationDraft
  draft: AutomationDraft
  targets: AutomationTargets
  capabilities: readonly string[]
  existingKey: string | undefined
}): SubmittedAutomationCreate {
  const { refused, kept, prepared, draft, targets, capabilities, existingKey } = options
  const digestsLost = Boolean(
    refused?.digestsLost ||
    kept?.digestsLost ||
    (kept?.trimmed && !kept.form && !kept.trimmedForms?.length)
  )
  const trimmedForms = digestsLost
    ? undefined
    : mergeTrimmedSentForms([...(refused?.trimmedForms ?? []), ...(kept?.trimmedForms ?? [])])
  return {
    params: automationCreateParams(
      prepared,
      targets,
      // The key of this form's last send: had that been made after all, this can't make a second.
      existingKey ??
        (capabilities.includes(AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY)
          ? randomV4Uuid()
          : undefined)
    ),
    draft: { ...draft },
    resumed: refused?.resumed ?? kept !== undefined,
    firstDraft: refused?.firstDraft ?? kept?.firstForm ?? kept?.form ?? { ...draft },
    priorDrafts: priorDraftsForRetry(refused, kept, draft),
    historyTrimmed: Boolean(refused?.historyTrimmed || kept?.trimmed),
    ...(trimmedForms ? { trimmedForms } : {}),
    ...(digestsLost ? { digestsLost: true } : {})
  }
}

async function submitAutomationCreate(
  state: {
    attempt: RefObject<SubmittedAutomationCreate | null>
    latestDraft: RefObject<AutomationDraft | null>
    rows: readonly MobileAutomationRow[]
    isCurrentSnapshot: () => boolean
    formKey: string
    triggerReconcile: () => void
  },
  request: {
    client: RpcClient
    draft: AutomationDraft
    untouched: AutomationDraft
    targets: AutomationTargets
    capabilities: readonly string[]
    current: () => boolean
    prepare?: () => Promise<AutomationDraft | null>
  }
): Promise<void> {
  const { attempt, latestDraft, rows, isCurrentSnapshot, formKey, triggerReconcile } = state
  const { client, draft, untouched, targets, capabilities, current, prepare } = request
  if (attempt.current?.affirmed) {
    triggerReconcile()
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
  const existingKey = attempt.current?.params.creationKey ?? kept?.creationKey
  if (
    existingKey &&
    isCurrentSnapshot() &&
    rows.some((entry) => entry.automation.creationKey === existingKey)
  ) {
    triggerReconcile()
    return
  }
  const submitted: SubmittedAutomationCreate =
    (refused ? null : attempt.current) ??
    buildSubmittedCreate({ refused, kept, prepared, draft, targets, capabilities, existingKey })
  if (submitted.params.creationKey) {
    await keepSentAutomation(formKey, {
      creationKey: submitted.params.creationKey,
      form: submitted.draft,
      firstForm: submitted.firstDraft,
      priorForms: submitted.priorDrafts,
      ...(submitted.historyTrimmed ? { trimmed: true } : {}),
      ...(submitted.trimmedForms ? { trimmedForms: submitted.trimmedForms } : {}),
      ...(submitted.digestsLost ? { digestsLost: true } : {}),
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
  if (isRefusedCreateResponse(response, Boolean(submitted.params.creationKey))) {
    notMade()
    automationCreateWrite.interpret(response)
  }
  try {
    submitted.replyId = automationCreateWrite.interpret(response).automation.id
  } catch {
    throw new Error(AUTOMATION_OUTCOME_UNKNOWN)
  }
  submitted.affirmed = true
  // A resumed or edited-since-send form may hold edits the computer's answer lacks; the list settles it.
  if (
    !submitted.resumed &&
    (!latestDraft.current || !automationDraftChanged(submitted.draft, latestDraft.current))
  ) {
    discardAutomationEditorDraft(formKey)
  }
}

export function useAutomationCreateAttempt(
  catalog: {
    rows: readonly MobileAutomationRow[]
    isCurrentSnapshot: () => boolean
    revision?: number
  },
  creating: boolean,
  onReconcile: (
    row: MobileAutomationRow,
    initialDraft?: AutomationDraft,
    openExisting?: boolean,
    initialTextStarts?: TextStarts
  ) => void,
  // The draft row key for New (omitted id) or an existing automation (id).
  draftKey: (automationId?: string) => string
) {
  const { rows, isCurrentSnapshot, revision: snapshotRevision } = catalog
  const formKey = draftKey()
  const attempt = useRef<SubmittedAutomationCreate | null>(null)
  const latestDraft = useRef<AutomationDraft | null>(null)
  const reconcileSeq = useRef(0)
  const dismissedConflictKey = useRef<string | null>(null)
  const [reconcileTrigger, setReconcileTrigger] = useState(0)
  const [conflict, setConflict] = useState<AutomationCreateDraftConflict | null>(null)
  const observeDraft = useCallback((draft: AutomationDraft) => {
    latestDraft.current = draft
  }, [])
  const resolvePending = useEffectEvent(() =>
    resolvePendingCreate(
      rows,
      creating,
      isCurrentSnapshot,
      formKey,
      attempt.current,
      latestDraft.current
    )
  )
  const settle = useEffectEvent((target: PendingCreate, initialDraft?: AutomationDraft) => {
    if (target.submitted) {
      target.submitted.affirmed = true
    }
    attempt.current = null
    dismissedConflictKey.current = null
    setConflict(null)
    discardAutomationEditorDraft(formKey)
    if (creating) {
      onReconcile(
        target.saved,
        initialDraft,
        undefined,
        initialDraft && Object.keys(target.textStarts).length > 0 ? target.textStarts : undefined
      )
    }
  })
  const isCreating = useEffectEvent(() => creating)
  const reconcile = useEffectEvent(() => {
    const pending = resolvePending()
    if (!pending) {
      setConflict((current) => (current ? null : current))
      return
    }
    if (!pending.changed) {
      reconcileSeq.current += 1
      settle(pending, undefined)
      return
    }
    // Edits made since stay in the closed form until it is opened.
    if (!creating) {
      return
    }
    const token = ++reconcileSeq.current
    const editKey = draftKey(pending.saved.automation.id)
    void loadAutomationEditorDraftEdits(editKey).then((existingEdits) => {
      if (token !== reconcileSeq.current || existingEdits === undefined) {
        return
      }
      const latest = resolvePending()
      if (!latest || !creating || latest.saved.automation.id !== pending.saved.automation.id) {
        return
      }
      if (!latest.changed) {
        settle(latest, undefined)
        return
      }
      const existing = existingEditsRelativeTo(editKey, latest.baseline, existingEdits)
      if (!existing || !draftEditsConflict(existing, latest.changes, latest.baseline)) {
        settle(latest, mergeReconciledDraft(latest.baseline, existing, latest.changes))
        return
      }
      const conflictKey = `${latest.saved.automation.id}:${latest.creationKey}`
      if (dismissedConflictKey.current === conflictKey) {
        return
      }
      const nextConflict = createDraftConflict(latest, conflictKey, {
        resolvePending,
        isCreating,
        draftKey,
        onSettle: settle,
        onKeepExisting: (saved) => {
          dismissedConflictKey.current = null
          setConflict(null)
          onReconcile(saved, undefined, true)
        },
        onDismiss: (key) => {
          dismissedConflictKey.current = key || null
          setConflict(null)
        }
      })
      setConflict((current) =>
        current && current.key === conflictKey && current.row === latest.saved
          ? current
          : nextConflict
      )
    })
  })
  useEffect(() => {
    if (!creating) {
      dismissedConflictKey.current = null
      setConflict((current) => (current ? null : current))
    }
    reconcile()
    return () => {
      reconcileSeq.current += 1
    }
  }, [rows, creating, formKey, snapshotRevision, reconcileTrigger])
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
  const activeConflict =
    creating && conflict && rows.some((entry) => entry.automation.id === conflict.row.automation.id)
      ? conflict
      : null
  return {
    conflict: activeConflict,
    observeDraft,
    reset: () => {
      attempt.current = null
      latestDraft.current = null
      dismissedConflictKey.current = null
      reconcileSeq.current += 1
      setConflict(null)
    },
    submit: (
      client: RpcClient,
      draft: AutomationDraft,
      untouched: AutomationDraft,
      targets: AutomationTargets,
      capabilities: readonly string[],
      current: () => boolean,
      prepare?: () => Promise<AutomationDraft | null>
    ) =>
      submitAutomationCreate(
        {
          attempt,
          latestDraft,
          rows,
          isCurrentSnapshot,
          formKey,
          triggerReconcile: () => {
            dismissedConflictKey.current = null
            setReconcileTrigger((value) => value + 1)
          }
        },
        {
          client,
          draft,
          untouched,
          targets,
          capabilities,
          current,
          prepare
        }
      )
  }
}
