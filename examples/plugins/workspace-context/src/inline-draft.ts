import {
  inlineEditLimit,
  type Preview,
  type SaveResult,
  type Selection,
  type Source
} from './protocol'

export type Draft = Preview & {
  workspaceKey: string
  file: Source
  original: string
  pending?: { state: 'saving' | 'timedOut'; text: string }
  message: string
  readOnlyReason?: string
}

export const drafts = new Map<string, Draft>()

// A save can finish after its draft has been discarded.
type SaveStatus = { pendingId?: string; receipt?: string; error?: string }
const saves = new Map<string, SaveStatus>()

export function discardDraft(key: string) {
  drafts.delete(key)
  const status = saves.get(key)
  if (status) {
    status.error = undefined
  }
}

export function draftStatus(key: string, message = '') {
  const status = saves.get(key)
  return [message, status?.error, status?.receipt].filter(Boolean).join(' ')
}

function trackDraft(key: string, draft: Draft) {
  // A failed save may have restored another editor's version at this path.
  if (draft.pending || draft.text !== draft.original || saves.get(key)?.error) {
    drafts.set(key, draft)
  } else {
    drafts.delete(key)
  }
}

export function editDraft(key: string, draft: Draft, value: string) {
  draft.text = draftText(draft.original, value)
  draft.message = ''
  trackDraft(key, draft)
}

export async function saveDraft(key: string, draft: Draft, selection: Selection) {
  const saveId = crypto.getRandomValues(new Uint32Array(4)).join('-')
  const status = { ...saves.get(key), pendingId: saveId }
  saves.set(key, status)
  draft.pending = { state: 'saving', text: draft.text }
  trackDraft(key, draft)
  try {
    const saved = await orca.plugin.request('context.save', {
      ...selection,
      saveId,
      text: draft.text,
      digest: draft.digest
    })
    recordSave(key, saveId, saved)
  } catch (error) {
    if (saves.get(key)?.pendingId !== saveId) {
      return
    }
    const message = error instanceof Error ? error.message : String(error)
    if (error instanceof Error && 'code' in error && error.code === 'timeout') {
      draft.pending.state = 'timedOut'
      status.error = `${message}. Waiting for confirmation. Reopen this row to check again. Copy your edits before discarding this draft.`
      return
    }
    recordSave(key, saveId, { error: message })
  }
}

export async function checkSave(key: string) {
  const saveId = saves.get(key)?.pendingId
  if (!saveId || drafts.get(key)?.pending?.state !== 'timedOut') {
    return
  }
  const result = await orca.plugin.request('context.saveResult', { saveId }).catch(() => null)
  if (result) {
    recordSave(key, saveId, result)
  }
}

export function recordSave(key: string, saveId: string, result: SaveResult) {
  const status = saves.get(key)
  if (!status || status.pendingId !== saveId) {
    return
  }
  status.pendingId = undefined
  if ('error' in result) {
    status.error = result.error
  } else {
    status.error = undefined
    status.receipt = `Check the previous file for edits from other apps before removing it. ${result.recoveryPath}`
  }
  const draft = drafts.get(key)
  if (!draft?.pending) {
    return
  }
  const { text } = draft.pending
  draft.pending = undefined
  if (!('error' in result)) {
    draft.original = text
    draft.digest = result.digest
    draft.message = draft.text === text ? 'Saved.' : ''
  }
  trackDraft(key, draft)
}

const encoder = new TextEncoder()

export function tooLarge(text: string) {
  return text.length > inlineEditLimit || encoder.encode(text).byteLength > inlineEditLimit
}

export function draftText(original: string, value: string) {
  return original.includes('\r\n') && !/(?<!\r)\n/.test(original)
    ? value.replaceAll('\n', '\r\n')
    : value
}
