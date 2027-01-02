import { canonicalJson } from '#shared/json/canonical-json'
import {
  automationDraftEdits,
  normalizedDraftField,
  type AutomationDraft
} from './automation-draft'
import { readAutomationEditorDraft } from './automation-editor-draft-row'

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

/** What the form holds that was neither sent nor is on the computer. */
export function editsSinceSent(
  current: AutomationDraft,
  sent: AutomationDraft,
  priors: readonly AutomationDraft[],
  saved: AutomationDraft,
  trimmedFields?: readonly string[]
): Partial<AutomationDraft> {
  const savedEntries = new Map(Object.entries(saved))
  const matchScore = (candidate: AutomationDraft): number => {
    let matches = 0
    for (const [key, value] of Object.entries(candidate)) {
      if (key === 'targetEdited' || key === 'setupDecisionEdited') {
        continue
      }
      if (
        normalizedDraftField(key, value, candidate) ===
        normalizedDraftField(key, savedEntries.get(key), saved)
      ) {
        matches += 1
      }
    }
    return matches
  }
  // Pick the sent form(s) closest to what the computer saved; on a tie, keep disputed local edits.
  let bestScore = -1
  let best: AutomationDraft[] = []
  for (const candidate of [sent, ...priors]) {
    const score = matchScore(candidate)
    if (score > bestScore) {
      bestScore = score
      best = [candidate]
    } else if (score === bestScore) {
      best.push(candidate)
    }
  }
  const bestMaps = best.map((candidate) => new Map(Object.entries(candidate)))
  const trimmedFieldSet = new Set(trimmedFields)
  return Object.fromEntries(
    Object.entries(current).filter(([key, value]) => {
      if (key === 'targetEdited' || key === 'setupDecisionEdited') {
        return false
      }
      if (
        normalizedDraftField(key, value, current) ===
        normalizedDraftField(key, savedEntries.get(key), saved)
      ) {
        return false
      }
      return (
        !bestMaps.every((entries) => entries.get(key) === value) ||
        (key !== 'setupTrustHash' && trimmedFieldSet.has(key))
      )
    })
  )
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

/** Local edits relative to `saved` when sent history was trimmed: keeps touched fields and post-send changes without reverting untouched desktop edits. */
function editsWhenTrimmed(
  current: AutomationDraft,
  saved: AutomationDraft,
  edits: Partial<AutomationDraft> | null,
  sentDraft?: AutomationDraft,
  priors?: readonly AutomationDraft[],
  trimmedFields?: readonly string[]
): Partial<AutomationDraft> {
  const savedEntries = new Map(Object.entries(saved))
  const sentEntries = sentDraft ? new Map(Object.entries(sentDraft)) : null
  const sentMaps = [
    ...(sentEntries ? [sentEntries] : []),
    ...(priors ?? []).map((c) => new Map(Object.entries(c)))
  ]
  const editKeys = new Set(edits ? Object.keys(edits) : [])
  const trimmedFieldSet = new Set(trimmedFields)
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
      return (
        editKeys.has(key) ||
        trimmedFieldSet.has(key) ||
        sentMaps.some((entries) => entries.get(key) !== value)
      )
    })
  )
}

export function reconcileSentChanges(
  current: AutomationDraft,
  baseline: AutomationDraft,
  options: {
    sentDraft?: AutomationDraft
    priors?: readonly AutomationDraft[]
    edits?: Partial<AutomationDraft> | null
    trimmed?: boolean
    trimmedFields?: readonly string[]
  }
): Partial<AutomationDraft> {
  if (!options.sentDraft || options.trimmed) {
    return editsWhenTrimmed(
      current,
      baseline,
      options.edits ?? null,
      options.sentDraft,
      options.priors,
      options.trimmedFields
    )
  }
  return editsSinceSent(
    current,
    options.sentDraft,
    options.priors ?? [],
    baseline,
    options.trimmedFields
  )
}
