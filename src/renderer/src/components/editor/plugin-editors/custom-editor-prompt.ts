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

/** Sanitizes frame-supplied selection text and prepends the host-owned relative path. */
export function formatCustomEditorPrompt({
  relativePath,
  selection,
  instruction
}: CustomEditorPromptInput): FormattedCustomEditorPrompt {
  const pathResult = stripHiddenPromptCharacters(relativePath)
  const labelResult = selection ? stripHiddenPromptCharacters(selection.label) : null
  const detailsResult = selection?.details ? stripHiddenPromptCharacters(selection.details) : null
  const instructionResult = stripHiddenPromptCharacters(instruction)

  const cleanPath = sanitizeSingleLinePath(pathResult.text)
  const cleanLabel = labelResult ? labelResult.text.replace(/\s+/g, ' ').trim() : ''
  const cleanDetails = detailsResult ? detailsResult.text.trim() : ''
  const cleanInstruction = instructionResult.text.trim()
  const hiddenCharactersRemoved = mergeHiddenRemovals([
    pathResult.removed,
    labelResult?.removed ?? null,
    detailsResult?.removed ?? null,
    instructionResult.removed
  ])
  if (!cleanLabel && !cleanInstruction) {
    return { prompt: '', selectionLabel: '', hasInstruction: false, hiddenCharactersRemoved }
  }
  const context = [
    cleanPath && `File: ${cleanPath}`,
    cleanLabel && `Selected: ${cleanLabel}`,
    cleanDetails
  ]
    .filter(Boolean)
    .join('\n')
  return {
    prompt: [context, cleanInstruction].filter(Boolean).join('\n\n'),
    selectionLabel: cleanLabel,
    hasInstruction: cleanInstruction.length > 0,
    hiddenCharactersRemoved
  }
}
