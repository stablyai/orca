import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { LinearIssueTextField } from './linear-issue-text-save-plan'

type LinearIssueTextDraftSource = Pick<LinearIssue, 'description' | 'id' | 'title'>
type LinearIssueText = Record<LinearIssueTextField, string>

export type LinearIssueTextDraftState = LinearIssueText & {
  issueId: string
  source: LinearIssueText
  /** Refused text nobody edited since; it yields when the issue's own text changes. */
  refused: Partial<LinearIssueText>
}

const textFields = ['title', 'description'] as const

type RefusedLinearIssueText = { text: string; typedOver: string }
// Text refused after its editor closed; the next editor of that issue shows it once.
const refusedAfterClose = new Map<
  string,
  Partial<Record<LinearIssueTextField, RefusedLinearIssueText>>
>()

type LinearIssueTextSave = { issueId: string; field: LinearIssueTextField }
// Saves can settle out of order; only the last one started for a field may bring its text back.
const latestSaves = new Map<string, LinearIssueTextSave>()
const latestSaveKey = ({ issueId, field }: LinearIssueTextSave): string => `${field}:${issueId}`

function getLinearIssueText(issue: LinearIssueTextDraftSource): LinearIssueText {
  return { title: issue.title, description: issue.description ?? '' }
}

export function createLinearIssueTextDraftState(
  issue: LinearIssueTextDraftSource
): LinearIssueTextDraftState {
  const source = getLinearIssueText(issue)
  const kept = refusedAfterClose.get(issue.id)
  const refused: Partial<LinearIssueText> = {}
  for (const field of textFields) {
    if (kept?.[field]?.typedOver === source[field]) {
      refused[field] = kept[field].text
    }
  }
  return { issueId: issue.id, source, refused, ...source, ...refused }
}

export function resolveLinearIssueTextDraftState(
  state: LinearIssueTextDraftState,
  issue: LinearIssueTextDraftSource
): LinearIssueTextDraftState {
  const source = getLinearIssueText(issue)
  if (state.issueId !== issue.id) {
    return createLinearIssueTextDraftState(issue)
  }
  if (state.source.title === source.title && state.source.description === source.description) {
    return state
  }
  const next = { ...state, source, refused: { ...state.refused } }
  for (const field of textFields) {
    if (source[field] === state.source[field]) {
      continue
    }
    if (state[field] === state.source[field] || state[field] === state.refused[field]) {
      next[field] = source[field]
    }
    delete next.refused[field]
  }
  return next
}

/** The rollback of a refused save resets the draft, so the text goes back unless it was edited since. */
export function restoreRefusedLinearIssueText(
  state: LinearIssueTextDraftState,
  issue: LinearIssueTextDraftSource,
  field: LinearIssueTextField,
  text: string
): LinearIssueTextDraftState {
  const editedSince = state[field] !== state.source[field] && state[field] !== text
  if (state.issueId !== issue.id || editedSince) {
    return state
  }
  const source = { ...state.source, [field]: getLinearIssueText(issue)[field] }
  return { ...state, source, refused: { ...state.refused, [field]: text }, [field]: text }
}

export function startLinearIssueTextSave(
  issueId: string,
  field: LinearIssueTextField
): LinearIssueTextSave {
  const save = { issueId, field }
  latestSaves.set(latestSaveKey(save), save)
  delete refusedAfterClose.get(issueId)?.[field]
  return save
}

export function isLatestLinearIssueTextSave(save: LinearIssueTextSave): boolean {
  return latestSaves.get(latestSaveKey(save)) === save
}

export function endLinearIssueTextSave(save: LinearIssueTextSave): void {
  if (isLatestLinearIssueTextSave(save)) {
    latestSaves.delete(latestSaveKey(save))
  }
}

export function keepRefusedLinearIssueText(
  issue: LinearIssueTextDraftSource,
  field: LinearIssueTextField,
  text: string
): void {
  const typedOver = getLinearIssueText(issue)[field]
  refusedAfterClose.set(issue.id, {
    ...refusedAfterClose.get(issue.id),
    [field]: { text, typedOver }
  })
}

export function forgetRefusedLinearIssueText(issueId: string): void {
  refusedAfterClose.delete(issueId)
}
