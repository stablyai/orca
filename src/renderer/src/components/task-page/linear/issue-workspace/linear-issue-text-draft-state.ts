import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import type { LinearIssueTextField } from './linear-issue-text-save-plan'

type LinearIssueTextDraftSource = Pick<LinearIssue, 'description' | 'title'>
type LinearIssueText = Record<LinearIssueTextField, string>

export type LinearIssueTextDraftState = LinearIssueText & {
  draftKey: string
  source: LinearIssueText
  /** The stored text each draft was typed over; `source` also holds saves Linear has not confirmed. */
  base: LinearIssueText
  /** Refused text nobody edited since; it yields when the issue's own text changes. */
  refused: Partial<LinearIssueText>
}

/** Refused text may only be sent again over the connection that refused it. */
export function linearIssueTextDraftKey(
  source: TaskSourceContext | null | undefined,
  issueId: string
): string {
  return `${source?.hostId ?? ''}\0${issueId}`
}

const textFields = ['title', 'description'] as const

type RefusedLinearIssueText = { text: string; typedOver: string }
// Text refused after its editor closed; the next editor with that draft key shows it once.
const refusedAfterClose = new Map<
  string,
  Partial<Record<LinearIssueTextField, RefusedLinearIssueText>>
>()

type LinearIssueTextSave = {
  draftKey: string
  field: LinearIssueTextField
  text: string
  /** What Linear holds before this save: the outcome of the one before it, if that is still on its way. */
  base: Promise<string>
  /** What Linear holds after it: `text`, or the base when Linear refused it. */
  stored: PromiseWithResolvers<string>
}
// Saves can settle out of order; only the last one started for a field may bring its text back.
const latestSaves = new Map<string, LinearIssueTextSave>()
const latestSaveKey = ({
  draftKey,
  field
}: Pick<LinearIssueTextSave, 'draftKey' | 'field'>): string => `${field}:${draftKey}`

function getLinearIssueText(issue: LinearIssueTextDraftSource): LinearIssueText {
  return { title: issue.title, description: issue.description ?? '' }
}

export function createLinearIssueTextDraftState(
  draftKey: string,
  issue: LinearIssueTextDraftSource
): LinearIssueTextDraftState {
  const source = getLinearIssueText(issue)
  const kept = refusedAfterClose.get(draftKey)
  const refused: Partial<LinearIssueText> = {}
  for (const field of textFields) {
    if (kept?.[field]?.typedOver === source[field]) {
      refused[field] = kept[field].text
    }
  }
  return { draftKey, source, base: source, refused, ...source, ...refused }
}

export function resolveLinearIssueTextDraftState(
  state: LinearIssueTextDraftState,
  draftKey: string,
  issue: LinearIssueTextDraftSource
): LinearIssueTextDraftState {
  const source = getLinearIssueText(issue)
  if (state.draftKey !== draftKey) {
    return createLinearIssueTextDraftState(draftKey, issue)
  }
  if (state.source.title === source.title && state.source.description === source.description) {
    return state
  }
  const next = { ...state, source, base: { ...state.base }, refused: { ...state.refused } }
  for (const field of textFields) {
    if (source[field] === state.source[field]) {
      continue
    }
    if (state[field] === state.source[field] || state[field] === state.refused[field]) {
      next[field] = source[field]
      next.base[field] = source[field]
    }
    delete next.refused[field]
  }
  return next
}

/** A confirmed save is what the next edit starts from, unless newer stored text has replaced its base. */
export function confirmLinearIssueText(
  state: LinearIssueTextDraftState,
  { draftKey, field, text }: LinearIssueTextSave,
  base: string
): LinearIssueTextDraftState {
  return state.draftKey === draftKey && state.base[field] === base
    ? { ...state, base: { ...state.base, [field]: text } }
    : state
}

/** The rollback of a refused save resets the draft, so the text goes back unless it was edited since. */
export function restoreRefusedLinearIssueText(
  state: LinearIssueTextDraftState,
  draftKey: string,
  issue: LinearIssueTextDraftSource,
  field: LinearIssueTextField,
  text: string
): LinearIssueTextDraftState {
  const editedSince = state[field] !== state.source[field] && state[field] !== text
  if (state.draftKey !== draftKey || editedSince) {
    return state
  }
  const source = { ...state.source, [field]: getLinearIssueText(issue)[field] }
  return { ...state, source, refused: { ...state.refused, [field]: text }, [field]: text }
}

/** Null while the same text is on its way: closing the window saves it, and so does the blur that follows. */
export function startLinearIssueTextSave(
  draftKey: string,
  field: LinearIssueTextField,
  text: string,
  base: string
): LinearIssueTextSave | null {
  const previous = latestSaves.get(latestSaveKey({ draftKey, field }))
  if (previous?.text === text) {
    return null
  }
  const save = {
    draftKey,
    field,
    text,
    base: previous?.stored.promise ?? Promise.resolve(base),
    stored: Promise.withResolvers<string>()
  }
  latestSaves.set(latestSaveKey(save), save)
  delete refusedAfterClose.get(draftKey)?.[field]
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
  draftKey: string,
  issue: LinearIssueTextDraftSource,
  field: LinearIssueTextField,
  text: string
): void {
  const typedOver = getLinearIssueText(issue)[field]
  refusedAfterClose.set(draftKey, {
    ...refusedAfterClose.get(draftKey),
    [field]: { text, typedOver }
  })
}

export function forgetRefusedLinearIssueText(draftKey: string): void {
  refusedAfterClose.delete(draftKey)
}
