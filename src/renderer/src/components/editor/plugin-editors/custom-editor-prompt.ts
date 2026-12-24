import {
  stripHiddenPromptCharacters,
  type HiddenCharacterKind,
  type HiddenCharacterRemoval
} from '../../../../../shared/text/prompt-hidden-characters'
import type { CustomEditorSelection } from '../../../../../shared/plugins/frames/plugin-custom-editor-bridge'

export type CustomEditorPromptInput = {
  relativePath: string
  selection: CustomEditorSelection | null
  instruction: string
}

export type FormattedCustomEditorPrompt = {
  prompt: string
  selectionLabel: string
  hasInstruction: boolean
  hiddenCharactersRemoved: HiddenCharacterRemoval | null
}

function mergeHiddenRemovals(
  removals: readonly (HiddenCharacterRemoval | null)[]
): HiddenCharacterRemoval | null {
  let count = 0
  const kinds = new Set<HiddenCharacterKind>()
  for (const removal of removals) {
    if (removal) {
      count += removal.count
      removal.kinds.forEach((kind) => kinds.add(kind))
    }
  }
  return count > 0 ? { count, kinds: [...kinds] } : null
}

export const shouldClearSubmittedDraft = (
  submittedRevision: number,
  currentRevision: number
): boolean => submittedRevision === currentRevision

const ESCAPED_CONTROL: Record<number, string> = { 0x09: '\\t', 0x0a: '\\n', 0x0d: '\\r' }

function sanitizeSingleLinePath(value: string): string {
  if (!value.trim()) {
    return ''
  }
  let out = ''
  for (const ch of value) {
    const code = ch.charCodeAt(0)
    out +=
      code <= 0x1f || code === 0x7f
        ? (ESCAPED_CONTROL[code] ?? `\\x${code.toString(16).padStart(2, '0')}`)
        : ch
  }
  return out
}

export type SanitizedPromptText = { text: string; removed: HiddenCharacterRemoval | null }

const sanitizeText = (raw: string, singleLine = false): SanitizedPromptText => {
  const { text, removed } = stripHiddenPromptCharacters(raw)
  return { text: (singleLine ? text.replace(/\s+/g, ' ') : text).trim(), removed }
}

export const sanitizeDraft = (instruction: string): SanitizedPromptText => sanitizeText(instruction)

export const sanitizeSelectionLabel = (s: CustomEditorSelection | null): SanitizedPromptText =>
  s ? sanitizeText(s.label, true) : { text: '', removed: null }

/** Assembles a prompt from host path, selection, and pre-sanitized draft/label. */
export function assemblePrompt(
  relativePath: string,
  selection: CustomEditorSelection | null,
  draft: SanitizedPromptText,
  label = sanitizeSelectionLabel(selection)
): FormattedCustomEditorPrompt {
  const path = stripHiddenPromptCharacters(relativePath)
  const details = selection?.details ? stripHiddenPromptCharacters(selection.details) : null
  const hiddenCharactersRemoved = mergeHiddenRemovals([
    path.removed,
    label.removed,
    details?.removed ?? null,
    draft.removed
  ])
  if (!label.text && !draft.text) {
    return { prompt: '', selectionLabel: '', hasInstruction: false, hiddenCharactersRemoved }
  }
  const cleanPath = sanitizeSingleLinePath(path.text)
  const context = [
    cleanPath && `File: ${cleanPath}`,
    label.text && `Selected: ${label.text}`,
    details?.text.trim()
  ]
    .filter(Boolean)
    .join('\n')
  return {
    prompt: [context, draft.text].filter(Boolean).join('\n\n'),
    selectionLabel: label.text,
    hasInstruction: draft.text.length > 0,
    hiddenCharactersRemoved
  }
}

export const formatCustomEditorPrompt = (i: CustomEditorPromptInput): FormattedCustomEditorPrompt =>
  assemblePrompt(i.relativePath, i.selection, sanitizeDraft(i.instruction))
