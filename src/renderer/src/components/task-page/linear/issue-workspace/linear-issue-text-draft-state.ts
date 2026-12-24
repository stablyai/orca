import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { LinearIssueTextField } from './linear-issue-text-save-plan'

type LinearIssueTextDraftSource = Pick<LinearIssue, 'description' | 'id' | 'title'>
type LinearIssueText = Record<LinearIssueTextField, string>

export type LinearIssueTextDraftState = LinearIssueText & {
  issueId: string
  source: LinearIssueText
  refused: Partial<LinearIssueText>
}

// Text refused after its editor closed; the next editor of that issue shows it once.
const refusedAfterClose = new Map<string, Partial<LinearIssueText>>()

function getLinearIssueText(issue: LinearIssueTextDraftSource): LinearIssueText {
  return { title: issue.title, description: issue.description ?? '' }
}

export function createLinearIssueTextDraftState(
  issue: LinearIssueTextDraftSource
): LinearIssueTextDraftState {
  const source = getLinearIssueText(issue)
  const refused = refusedAfterClose.get(issue.id) ?? {}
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
  return {
    ...state,
    source,
    title: state.title === state.source.title ? source.title : state.title,
    description:
      state.description === state.source.description ? source.description : state.description
  }
}

/** The rollback of a refused save resets the draft, so the text goes back unless it was edited since. */
export function restoreRefusedLinearIssueText(
  state: LinearIssueTextDraftState,
  issue: LinearIssueTextDraftSource,
  field: LinearIssueTextField,
  text: string
): LinearIssueTextDraftState {
  if (state.issueId !== issue.id) {
    return state
  }
  const refused = { ...state.refused, [field]: text }
  if (state[field] !== state.source[field]) {
    return { ...state, refused }
  }
  const source = { ...state.source, [field]: getLinearIssueText(issue)[field] }
  return { ...state, source, refused, [field]: text }
}

export function isRefusedLinearIssueText(
  state: LinearIssueTextDraftState,
  field: LinearIssueTextField
): boolean {
  return state[field] === state.refused[field] && state[field] !== state.source[field]
}

export function keepRefusedLinearIssueText(
  issueId: string,
  field: LinearIssueTextField,
  text: string
): void {
  refusedAfterClose.set(issueId, { ...refusedAfterClose.get(issueId), [field]: text })
}

export function forgetRefusedLinearIssueText(issueId: string): void {
  refusedAfterClose.delete(issueId)
}
