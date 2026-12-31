import type { LinearIssue } from '#shared/linear/issue-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import type { LinearIssueUpdate } from '#shared/work-items/issue-mutation-types'
import type { LinearIssueTextField } from './linear-issue-text-save-plan'

type LinearIssueTextDraftSource = Pick<LinearIssue, 'description' | 'title'>
type LinearIssueText = Record<LinearIssueTextField, string>
/** What an edit started from, for the merge with what others wrote since. */
type LinearDescriptionStart = Required<
  Pick<LinearIssueUpdate, 'baseDescription' | 'unconfirmedDescriptions'>
>
type LinearDescriptionEdit = {
  typedOver: string
  /** Pending while that text is still being saved, so every open editor learns how the save ended. */
  start: Promise<LinearDescriptionStart>
}

type LinearIssueTextDraftState = LinearIssueText & {
  draftKey: string
  source: LinearIssueText
  descriptionEdit: LinearDescriptionEdit
  /** Refused text nobody edited since; it yields when the issue's own text changes. */
  refused: Partial<LinearIssueText>
  /** Dropped for newer text; undo brings it back, and it was still typed over the older one. */
  dropped?: { description: string; descriptionEdit: LinearDescriptionEdit }
  /** Rises when undo may no longer bring `dropped` back: over what came since, it would remove newer text. */
  expiredDrops: number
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
  /** Pending until the save before this one has ended. */
  start: Promise<LinearDescriptionStart>
  /** What the next edit starts from once this save has ended. */
  next: Promise<LinearDescriptionStart>
  settle: (stored: boolean) => void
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

/** The text shown for an issue can be a save on its way, which Linear may still refuse. */
function editOver(draftKey: string, description: string): LinearDescriptionEdit {
  const save = latestSaves.get(latestSaveKey({ draftKey, field: 'description' }))
  return {
    typedOver: description,
    start:
      save?.text.trimEnd() === description.trimEnd()
        ? save.next
        : Promise.resolve({ baseDescription: description, unconfirmedDescriptions: [] })
  }
}

export function createLinearIssueTextDraftState(
  draftKey: string,
  issue: LinearIssueTextDraftSource
): LinearIssueTextDraftState {
  const source = getLinearIssueText(issue)
  const kept = refusedAfterClose.get(draftKey)
  const refused: Partial<LinearIssueText> = {}
  let descriptionEdit = editOver(draftKey, source.description)
  for (const field of textFields) {
    if (kept?.[field]?.typedOver === source[field]) {
      refused[field] = kept[field].text
      if (field === 'description') {
        descriptionEdit = kept[field].descriptionEdit
      }
    }
  }
  return { draftKey, source, descriptionEdit, refused, expiredDrops: 0, ...source, ...refused }
}

function expireDropped(state: LinearIssueTextDraftState): LinearIssueTextDraftState {
  return state.dropped
    ? { ...state, dropped: undefined, expiredDrops: state.expiredDrops + 1 }
    : state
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
  const isNewDescription = state.source.description !== source.description
  const current = isNewDescription ? expireDropped(state) : state
  const next = { ...current, source, refused: { ...state.refused } }
  for (const field of textFields) {
    if (source[field] === state.source[field]) {
      continue
    }
    if (state[field] === state.source[field] || state[field] === state.refused[field]) {
      next[field] = source[field]
      if (field === 'description') {
        next.descriptionEdit = editOver(draftKey, source.description)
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
  const { draftKey, source, descriptionEdit, dropped } = state
  if (dropped && description.trimEnd() === dropped.description.trimEnd()) {
    return { ...state, description, descriptionEdit: dropped.descriptionEdit, dropped: undefined }
  }
  const isBackToNewerText =
    source.description !== descriptionEdit.typedOver &&
    description.trimEnd() === source.description.trimEnd()
  return isBackToNewerText
    ? {
        ...state,
        description,
        descriptionEdit: editOver(draftKey, source.description),
        dropped: { description: state.description, descriptionEdit }
      }
    : { ...state, description }
}

export function withSentLinearIssueText(
  state: LinearIssueTextDraftState,
  save: LinearIssueTextSave
): LinearIssueTextDraftState {
  return state.draftKey === save.draftKey && save.field === 'description'
    ? {
        ...expireDropped(state),
        descriptionEdit: { ...state.descriptionEdit, start: save.next }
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
    ...state,
    source,
    descriptionEdit:
      field === 'description'
        ? { typedOver: source.description, start: save.next }
        : state.descriptionEdit,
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
  const key = latestSaveKey({ draftKey, field })
  const previous = latestSaves.get(key)
  if (previous?.text === text) {
    return null
  }
  const start = previous ? previous.next.then(() => descriptionEdit.start) : descriptionEdit.start
  const { promise: stored, resolve: settle } = Promise.withResolvers<boolean>()
  const sent = text.trimEnd()
  const next = Promise.all([start, stored]).then(([from, isStored]) =>
    isStored
      ? { baseDescription: sent, unconfirmedDescriptions: [] }
      : {
          ...from,
          unconfirmedDescriptions: [
            ...from.unconfirmedDescriptions.filter((other) => other !== sent),
            sent
          ]
        }
  )
  const save = { draftKey, field, text, start, next, settle }
  latestSaves.set(key, save)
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
    [field]: { text, typedOver, descriptionEdit: { typedOver, start: save.next } }
  })
}

export function forgetRefusedLinearIssueText(draftKey: string): void {
  refusedAfterClose.delete(draftKey)
}
