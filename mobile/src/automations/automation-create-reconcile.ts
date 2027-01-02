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
  let sentEntries = new Map(Object.entries(sent))
  // Saved although an earlier send's answer was lost or refused, that earlier send is what the computer has.
  for (const prior of priors) {
    const priorEntries = Object.entries(prior)
    if (
      priorEntries.some(([key, value]) => {
        if (key === 'targetEdited' || key === 'setupDecisionEdited') {
          return false
        }
        const priorValue = normalizedEntry(key, value)
        const sentValue = normalizedEntry(key, sentEntries.get(key))
        const savedValue = normalizedEntry(key, savedEntries.get(key))
        return priorValue !== sentValue && priorValue === savedValue
      })
    ) {
      sentEntries = new Map(priorEntries)
      break
    }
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
