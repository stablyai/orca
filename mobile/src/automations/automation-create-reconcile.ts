import { canonicalJson } from '#shared/json/canonical-json'
import {
  COMPARABLE_AUTOMATION_DRAFT_FIELDS,
  UNDEFINED_DRAFT_FIELD_HASH,
  automationDraftEdits,
  newAutomationDraft,
  normalizedDraftField,
  normalizedDraftFieldHash,
  type AutomationDraft,
  type TrimmedSentForm
} from './automation-draft'
import {
  loadAutomationEditorDraftEdits,
  readAutomationEditorDraft,
  readSentAutomation
} from './automation-editor-draft-row'
import type { MobileAutomationRow } from './automation-reply-schema'
import type { TextStarts } from './automation-text-starts'

// Coupled fields must move together when reconciling a New draft over an existing automation's draft.
const TARGET_AND_SETUP_FIELDS: readonly (keyof AutomationDraft)[] = [
  'setupId',
  'workspaceMode',
  'workspaceId',
  'baseBranch',
  'setupDecision',
  'setupTrustHash',
  'reuseSession'
]
const AGENT_LAUNCH_FIELDS: readonly (keyof AutomationDraft)[] = [
  'agentId',
  'surface',
  'extraAgentArgs',
  'reuseSession'
]
const COUPLED_DRAFT_GROUPS = [TARGET_AND_SETUP_FIELDS, AGENT_LAUNCH_FIELDS] as const

export function existingEditsRelativeTo(
  editKey: string,
  baseline: AutomationDraft,
  loadedEdits?: Partial<AutomationDraft> | null
): Partial<AutomationDraft> | null {
  const edits = loadedEdits === undefined ? readAutomationEditorDraft(editKey) : loadedEdits
  return edits ? automationDraftEdits(baseline, { ...baseline, ...edits }) : null
}

export function draftEditsConflict(
  existing: Partial<AutomationDraft>,
  changes: Partial<AutomationDraft>,
  baseline: AutomationDraft
): boolean {
  const existingKeys = Object.keys(existing).filter(
    (key) => key !== 'targetEdited' && key !== 'setupDecisionEdited'
  )
  const changeKeys = Object.keys(changes)
  const existingEntries = new Map(Object.entries(existing))
  const changeEntries = new Map(Object.entries(changes))
  const baselineEntries = new Map(Object.entries(baseline))
  if (
    changeKeys.some(
      (key) => existingEntries.has(key) && existingEntries.get(key) !== changeEntries.get(key)
    )
  ) {
    return true
  }
  return COUPLED_DRAFT_GROUPS.some((group) => {
    const existingTouches = group.some((key) => existingKeys.includes(key))
    const changesTouch = group.some((key) => changeKeys.includes(key))
    return (
      existingTouches &&
      changesTouch &&
      group.some(
        (key) =>
          (existingEntries.get(key) ?? baselineEntries.get(key)) !==
          (changeEntries.get(key) ?? baselineEntries.get(key))
      )
    )
  })
}

export function mergeReconciledDraft(
  baseline: AutomationDraft,
  existing: Partial<AutomationDraft> | null,
  changes: Partial<AutomationDraft>
): AutomationDraft {
  if (!existing) {
    return { ...baseline, ...changes }
  }
  const kept = new Map(Object.entries(existing))
  if (TARGET_AND_SETUP_FIELDS.some((key) => key in changes)) {
    for (const key of TARGET_AND_SETUP_FIELDS) {
      kept.delete(key)
    }
    kept.delete('targetEdited')
    kept.delete('setupDecisionEdited')
  }
  if (AGENT_LAUNCH_FIELDS.some((key) => key in changes)) {
    for (const key of AGENT_LAUNCH_FIELDS) {
      kept.delete(key)
    }
  }
  return { ...baseline, ...Object.fromEntries(kept), ...changes }
}

type SentCandidate =
  | {
      readonly kind: 'form'
      readonly form: AutomationDraft
      readonly entries: Map<string, unknown>
    }
  | { readonly kind: 'digest'; readonly digest: TrimmedSentForm }

function candidateFieldHash(candidate: SentCandidate, key: string): string {
  if (candidate.kind === 'form') {
    return normalizedDraftFieldHash(key, candidate.entries.get(key), candidate.form)
  }
  return candidate.digest[key] ?? UNDEFINED_DRAFT_FIELD_HASH
}

export type ReconciledSentChanges = {
  changes: Partial<AutomationDraft>
  textStarts: TextStarts
}

/** What the form holds that was neither sent nor is on the computer, plus text start hashes from matched sent form(s). */
function editsSinceSent(
  current: AutomationDraft,
  saved: AutomationDraft,
  options: {
    sentDraft?: AutomationDraft
    priors: readonly AutomationDraft[]
    trimmedForms: readonly TrimmedSentForm[]
  }
): ReconciledSentChanges {
  const savedEntries = new Map(Object.entries(saved))
  const savedHashes = new Map<string, string>(
    COMPARABLE_AUTOMATION_DRAFT_FIELDS.map((key) => [
      key,
      normalizedDraftFieldHash(key, savedEntries.get(key), saved)
    ])
  )
  savedHashes.set('setupTrustHash', UNDEFINED_DRAFT_FIELD_HASH)

  const candidates: SentCandidate[] = [
    ...(options.sentDraft
      ? [
          {
            kind: 'form' as const,
            form: options.sentDraft,
            entries: new Map(Object.entries(options.sentDraft))
          }
        ]
      : []),
    ...options.priors.map((form) => ({
      kind: 'form' as const,
      form,
      entries: new Map(Object.entries(form))
    })),
    ...options.trimmedForms.map((digest) => ({ kind: 'digest' as const, digest }))
  ]

  const matchScore = (candidate: SentCandidate): number => {
    let matches = 0
    for (const key of COMPARABLE_AUTOMATION_DRAFT_FIELDS) {
      if (candidateFieldHash(candidate, key) === savedHashes.get(key)) {
        matches += 1
      }
    }
    return matches
  }
  // Pick the sent form(s) closest to what the computer saved; on a tie, keep disputed local edits.
  let bestScore = -1
  let best: SentCandidate[] = []
  for (const candidate of candidates) {
    const score = matchScore(candidate)
    if (score > bestScore) {
      bestScore = score
      best = [candidate]
    } else if (score === bestScore) {
      best.push(candidate)
    }
  }
  const changes: Partial<AutomationDraft> = Object.fromEntries(
    Object.entries(current).filter(([key, value]) => {
      if (key === 'targetEdited' || key === 'setupDecisionEdited') {
        return false
      }
      const currentHash = normalizedDraftFieldHash(key, value, current)
      if (currentHash === savedHashes.get(key)) {
        return false
      }
      return !best.every((candidate) => candidateFieldHash(candidate, key) === currentHash)
    })
  )
  const textStarts: TextStarts = {}
  for (const field of ['name', 'prompt'] as const) {
    if (!(field in changes)) {
      continue
    }
    const savedHash = savedHashes.get(field)
    const currentHash = normalizedDraftFieldHash(field, current[field], current)
    const bestHashes = best.map((candidate) => candidateFieldHash(candidate, field))
    textStarts[field] =
      savedHash !== undefined && bestHashes.includes(savedHash)
        ? savedHash
        : (bestHashes.find((hash) => hash !== currentHash) ?? bestHashes[0])
  }
  return { changes, textStarts }
}

export function priorDraftsForRetry(
  refused: { priorDrafts: readonly AutomationDraft[]; draft: AutomationDraft } | null,
  kept:
    | {
        firstForm?: AutomationDraft
        priorForms?: readonly AutomationDraft[]
        form?: AutomationDraft
      }
    | undefined,
  nextDraft: AutomationDraft
): AutomationDraft[] {
  const candidates = refused
    ? [...refused.priorDrafts, refused.draft]
    : kept
      ? [
          ...(kept.firstForm ? [kept.firstForm] : []),
          ...(kept.priorForms ?? []),
          ...(kept.form ? [kept.form] : [])
        ]
      : []
  const seen = new Set<string>([canonicalJson(nextDraft)])
  const unique: AutomationDraft[] = []
  for (const candidate of candidates) {
    const json = canonicalJson(candidate)
    if (!seen.has(json)) {
      seen.add(json)
      unique.push(candidate)
    }
  }
  return unique
}

/** Fallback when even trimmed form digests could not fit under the store cap: keeps touched fields without reverting untouched desktop edits. */
function editsWhenDigestsLost(
  current: AutomationDraft,
  saved: AutomationDraft,
  edits: Partial<AutomationDraft> | null,
  sentDraft?: AutomationDraft,
  priors?: readonly AutomationDraft[]
): Partial<AutomationDraft> {
  const savedEntries = new Map(Object.entries(saved))
  const sentEntries = sentDraft ? new Map(Object.entries(sentDraft)) : null
  const sentMaps = [
    ...(sentEntries ? [sentEntries] : []),
    ...(priors ?? []).map((c) => new Map(Object.entries(c)))
  ]
  const editKeys = new Set(edits ? Object.keys(edits) : [])
  return Object.fromEntries(
    Object.entries(current).filter(([key, value]) => {
      if (key === 'targetEdited' || key === 'setupDecisionEdited') {
        return false
      }
      // `setupTrustHash` is never populated on saved host automations.
      if (key === 'setupTrustHash') {
        return sentEntries !== null && value !== sentEntries.get(key)
      }
      if (
        normalizedDraftField(key, value, current) ===
        normalizedDraftField(key, savedEntries.get(key), saved)
      ) {
        return false
      }
      return editKeys.has(key) || sentMaps.some((entries) => entries.get(key) !== value)
    })
  )
}

export type AutomationCreateDraftConflict = {
  key: string
  row: MobileAutomationRow
  replace: () => void
  keepExisting: () => void
  dismiss: () => void
}

export type ReconcilablePendingCreate = {
  saved: MobileAutomationRow
  baseline: AutomationDraft
  changes: Partial<AutomationDraft>
  changed: boolean
}

export function createDraftConflict<T extends ReconcilablePendingCreate>(
  latest: T,
  conflictKey: string,
  actions: {
    resolvePending: () => T | null
    isCreating: () => boolean
    draftKey: (automationId?: string) => string
    onSettle: (target: T, initialDraft?: AutomationDraft) => void
    onKeepExisting: (row: MobileAutomationRow) => void
    onDismiss: (key: string) => void
  }
): AutomationCreateDraftConflict {
  let handled = false
  return {
    key: conflictKey,
    row: latest.saved,
    replace: () => {
      if (handled) {
        return
      }
      handled = true
      const confirmed = actions.resolvePending()
      if (!confirmed) {
        actions.onDismiss('')
        return
      }
      if (!confirmed.changed) {
        actions.onSettle(confirmed, undefined)
        return
      }
      const editKey = actions.draftKey(confirmed.saved.automation.id)
      void loadAutomationEditorDraftEdits(editKey).then((existingEdits) => {
        if (existingEdits === undefined || !actions.isCreating()) {
          actions.onDismiss('')
          return
        }
        const rechecked = actions.resolvePending()
        if (!rechecked || rechecked.saved.automation.id !== confirmed.saved.automation.id) {
          actions.onDismiss('')
          return
        }
        const existing = existingEditsRelativeTo(editKey, rechecked.baseline, existingEdits)
        actions.onSettle(
          rechecked,
          rechecked.changed
            ? mergeReconciledDraft(rechecked.baseline, existing, rechecked.changes)
            : undefined
        )
      })
    },
    keepExisting: () => {
      if (handled) {
        return
      }
      handled = true
      actions.onKeepExisting(latest.saved)
    },
    dismiss: () => {
      if (handled) {
        return
      }
      handled = true
      actions.onDismiss(conflictKey)
    }
  }
}

export function reconcileSentChanges(
  current: AutomationDraft,
  baseline: AutomationDraft,
  options: {
    sentDraft?: AutomationDraft
    priors?: readonly AutomationDraft[]
    trimmedForms?: readonly TrimmedSentForm[]
    edits?: Partial<AutomationDraft> | null
    trimmed?: boolean
    digestsLost?: boolean
  }
): ReconciledSentChanges {
  const priors = options.priors ?? []
  const trimmedForms = options.trimmedForms ?? []
  const hasCandidates =
    options.sentDraft !== undefined || priors.length > 0 || trimmedForms.length > 0
  const lostHistory =
    Boolean(options.digestsLost) ||
    (Boolean(options.trimmed) && options.sentDraft === undefined && trimmedForms.length === 0)
  if (!hasCandidates || lostHistory) {
    return {
      changes: editsWhenDigestsLost(
        current,
        baseline,
        options.edits ?? null,
        options.sentDraft,
        priors
      ),
      textStarts: {}
    }
  }
  return editsSinceSent(current, baseline, {
    sentDraft: options.sentDraft,
    priors,
    trimmedForms
  })
}

type PendingCreateCandidate = {
  params: { creationKey?: string }
  draft: AutomationDraft
  priorDrafts: AutomationDraft[]
  historyTrimmed?: boolean
  trimmedForms?: TrimmedSentForm[]
  digestsLost?: boolean
  replyId?: string
}

export type PendingCreate<T extends PendingCreateCandidate> = {
  submitted: T | null
  creationKey: string
  saved: MobileAutomationRow
  baseline: AutomationDraft
  changes: Partial<AutomationDraft>
  textStarts: TextStarts
  changed: boolean
}

export function resolvePendingCreate<T extends PendingCreateCandidate>(
  rows: readonly MobileAutomationRow[],
  creating: boolean,
  isCurrentSnapshot: () => boolean,
  formKey: string,
  submitted: T | null,
  latestDraft: AutomationDraft | null
): PendingCreate<T> | null {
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
