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
  saving: boolean
  message: string
  readOnlyReason?: string
}

export const drafts = new Map<string, Draft>()
const receipts = new Map<string, string>()
const saveErrors = new Map<string, string>()

export function discardDraft(key: string) {
  drafts.delete(key)
  saveErrors.delete(key)
}

export function draftStatus(key: string, message = '') {
  return [message, saveErrors.get(key), receipts.get(key)].filter(Boolean).join(' ')
}

function trackDraft(key: string, draft: Draft) {
  if (draft.text !== draft.original) {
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
  const previousDigest = draft.digest
  try {
    const saved = await orca.plugin.request('context.save', {
      ...selection,
      text: draft.text,
      digest: previousDigest
    })
    recordSave(key, draft, saved)
  } catch (error) {
    if (draft.digest === previousDigest) {
      recordSave(key, draft, { error: error instanceof Error ? error.message : String(error) })
    }
  }
}

export function recordSave(key: string, draft: Draft, result: SaveResult) {
  if ('error' in result) {
    saveErrors.set(key, result.error)
    return
  }
  draft.original = result.text
  draft.digest = result.digest
  receipts.set(
    key,
    `Check the previous file for edits from other apps before removing it. ${result.recoveryPath}`
  )
  saveErrors.delete(key)
  // Edits typed after a timeout still belong to the draft.
  draft.message = draft.text === result.text ? 'Saved.' : ''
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
