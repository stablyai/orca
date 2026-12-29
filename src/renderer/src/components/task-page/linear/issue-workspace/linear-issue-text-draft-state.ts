import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import type { LinearIssueUpdate } from '#shared/work-items/issue-mutation-types'
import type { LinearIssueTextField } from './linear-issue-text-save-plan'

type LinearIssueTextDraftSource = Pick<LinearIssue, 'description' | 'title'>
type LinearIssueText = Record<LinearIssueTextField, string>
/** What the description draft was typed over, for the merge with what others wrote since. */
type LinearDescriptionEdit = Required<
  Pick<LinearIssueUpdate, 'baseDescription' | 'unconfirmedDescriptions'>
>

export type LinearIssueTextDraftState = LinearIssueText & {
  draftKey: string
  source: LinearIssueText
  descriptionEdit: LinearDescriptionEdit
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

type RefusedLinearIssueText = {
  text: string
  typedOver: string
  descriptionEdit: LinearDescriptionEdit
}
// Text refused after its editor closed; the next editor with that draft key shows it once.
const refusedAfterClose = new Map<
  string,
  Partial<Record<LinearIssueTextField, RefusedLinearIssueText>>
>()

type LinearIssueTextSave = {
  draftKey: string
  field: LinearIssueTextField
  text: string
  descriptionEdit: LinearDescriptionEdit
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

/** Starts the edit from newly stored text; text of an unconfirmed save may not be stored. */
function editFromStored(edit: LinearDescriptionEdit, stored: string): LinearDescriptionEdit {
  return stored === edit.baseDescription || edit.unconfirmedDescriptions.includes(stored)
    ? edit
    : { baseDescription: stored, unconfirmedDescriptions: [] }
}

function withUnconfirmedSave({
  descriptionEdit,
  field,
  text
}: LinearIssueTextSave): LinearDescriptionEdit {
  const sent = text.trimEnd()
  const earlier = descriptionEdit.unconfirmedDescriptions.filter((other) => other !== sent)
  return field === 'description'
    ? { ...descriptionEdit, unconfirmedDescriptions: [...earlier, sent] }
    : descriptionEdit
}

export function createLinearIssueTextDraftState(
  draftKey: string,
  issue: LinearIssueTextDraftSource
): LinearIssueTextDraftState {
  const source = getLinearIssueText(issue)
  const kept = refusedAfterClose.get(draftKey)
  const refused: Partial<LinearIssueText> = {}
  let descriptionEdit: LinearDescriptionEdit = {
    baseDescription: source.description,
    unconfirmedDescriptions: []
  }
  for (const field of textFields) {
    if (kept?.[field]?.typedOver === source[field]) {
      refused[field] = kept[field].text
      if (field === 'description') {
        descriptionEdit = kept[field].descriptionEdit
      }
    }
  }
  return { draftKey, source, descriptionEdit, refused, ...source, ...refused }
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
  const next = { ...state, source, refused: { ...state.refused } }
  for (const field of textFields) {
    if (source[field] === state.source[field]) {
      continue
    }
    if (state[field] === state.source[field] || state[field] === state.refused[field]) {
      next[field] = source[field]
      if (field === 'description') {
        next.descriptionEdit = editFromStored(state.descriptionEdit, source.description)
      }
    }
    delete next.refused[field]
  }
  return next
}

export function editLinearDescription(
  state: LinearIssueTextDraftState,
  description: string
): LinearIssueTextDraftState {
  const isStored = description.trimEnd() === state.source.description.trimEnd()
  return {
    ...state,
    description,
    descriptionEdit: isStored
      ? editFromStored(state.descriptionEdit, state.source.description)
      : state.descriptionEdit
  }
}

export function withSentLinearIssueText(
  state: LinearIssueTextDraftState,
  save: LinearIssueTextSave
): LinearIssueTextDraftState {
  return state.draftKey === save.draftKey && save.field === 'description'
    ? { ...state, descriptionEdit: withUnconfirmedSave(save) }
    : state
}

/** A confirmed save is what the next edit starts from, unless newer stored text has replaced it. */
export function confirmLinearIssueText(
  state: LinearIssueTextDraftState,
  { draftKey, field, text }: LinearIssueTextSave
): LinearIssueTextDraftState {
  const baseDescription = text.trimEnd()
  const sent = state.descriptionEdit.unconfirmedDescriptions
  const index = sent.indexOf(baseDescription)
  return state.draftKey === draftKey && field === 'description' && index !== -1
    ? {
        ...state,
        descriptionEdit: { baseDescription, unconfirmedDescriptions: sent.slice(index + 1) }
      }
    : state
}

/** The rollback of a refused save resets the draft, so the text goes back unless it was edited since. */
export function restoreRefusedLinearIssueText(
  state: LinearIssueTextDraftState,
  issue: LinearIssueTextDraftSource,
  save: LinearIssueTextSave
): LinearIssueTextDraftState {
  const { draftKey, field, text } = save
  const editedSince = state[field] !== state.source[field] && state[field] !== text
  if (state.draftKey !== draftKey || editedSince) {
    return state
  }
  const source = { ...state.source, [field]: getLinearIssueText(issue)[field] }
  return {
    ...withSentLinearIssueText(state, save),
    source,
    refused: { ...state.refused, [field]: text },
    [field]: text
  }
}

/** Null while the same text is on its way: closing the window saves it, and so does the blur that follows. */
export function startLinearIssueTextSave(
  draftKey: string,
  field: LinearIssueTextField,
  text: string,
  descriptionEdit: LinearDescriptionEdit
): LinearIssueTextSave | null {
  const save = { draftKey, field, text, descriptionEdit }
  if (latestSaves.get(latestSaveKey(save))?.text === text) {
    return null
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
  issue: LinearIssueTextDraftSource,
  save: LinearIssueTextSave
): void {
  const { draftKey, field, text } = save
  const typedOver = getLinearIssueText(issue)[field]
  refusedAfterClose.set(draftKey, {
    ...refusedAfterClose.get(draftKey),
    [field]: { text, typedOver, descriptionEdit: withUnconfirmedSave(save) }
  })
}

export function forgetRefusedLinearIssueText(draftKey: string): void {
  refusedAfterClose.delete(draftKey)
}
