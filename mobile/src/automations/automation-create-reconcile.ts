import { automationDraftEdits, type AutomationDraft } from './automation-draft'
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

const normalizedEntry = (key: string, value: unknown) =>
  key === 'name' && typeof value === 'string' ? value.trim() : value

/** What the form holds that was neither sent nor is on the computer. */
export function editsSinceSent(
  current: AutomationDraft,
  sent: AutomationDraft,
  priors: readonly AutomationDraft[],
  saved: AutomationDraft
): Partial<AutomationDraft> {
  const savedEntries = new Map(Object.entries(saved))
  const matchScore = (candidate: AutomationDraft): number => {
    let matches = 0
    for (const [key, value] of Object.entries(candidate)) {
      if (key === 'targetEdited' || key === 'setupDecisionEdited') {
        continue
      }
      if (normalizedEntry(key, value) === normalizedEntry(key, savedEntries.get(key))) {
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
  return Object.fromEntries(
    Object.entries(current).filter(([key, value]) => {
      if (key === 'targetEdited' || key === 'setupDecisionEdited') {
        return false
      }
      if (key === 'name' && typeof value === 'string' && value.trim() === saved.name) {
        // Saved without the spaces around it, which are no edit.
        return false
      }
      if (value === savedEntries.get(key)) {
        return false
      }
      return !bestMaps.every((entries) => entries.get(key) === value)
    })
  )
}
