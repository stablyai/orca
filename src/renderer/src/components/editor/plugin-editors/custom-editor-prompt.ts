import {
  stripHiddenPromptCharacters,
  type HiddenCharacterKind,
  type HiddenCharacterRemoval
} from '../../../../../shared/text/prompt-hidden-characters'
import type { CustomEditorSelection } from '../../../../../shared/plugins/frames/plugin-custom-editor-bridge'

export type CustomEditorPromptInput = {
  /** Host-supplied path relative to the workspace root; never read from the frame. */
  relativePath: string
  selection: CustomEditorSelection | null
  instruction: string
}

export type FormattedCustomEditorPrompt = {
  prompt: string
  /** Sanitized single-line label safe to display in the host chip, or empty when no selection. */
  selectionLabel: string
  /** True only when the user typed visible (non-hidden, non-whitespace) instruction text. */
  hasInstruction: boolean
  hiddenCharactersRemoved: HiddenCharacterRemoval | null
}

function mergeHiddenRemovals(
  removals: readonly (HiddenCharacterRemoval | null)[]
): HiddenCharacterRemoval | null {
  let count = 0
  const kinds = new Set<HiddenCharacterKind>()
  for (const removal of removals) {
    if (!removal) {
      continue
    }
    count += removal.count
    for (const kind of removal.kinds) {
      kinds.add(kind)
    }
  }
  return count > 0 ? { count, kinds: [...kinds] } : null
}

/** Returns true only when the draft has not changed since delivery started. */
export function shouldClearSubmittedDraft(
  submittedRevision: number,
  currentRevision: number
): boolean {
  return submittedRevision === currentRevision
}

const ESCAPED_CONTROL: Record<number, string> = { 0x09: '\\t', 0x0a: '\\n', 0x0d: '\\r' }

function sanitizeSingleLinePath(value: string): string {
  if (value.trim().length === 0) {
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
  const hasInstruction = cleanInstruction.length > 0
  return {
    prompt: hasInstruction
      ? context
        ? `${context}\n\n${cleanInstruction}`
        : cleanInstruction
      : context,
    selectionLabel: cleanLabel,
    hasInstruction,
    hiddenCharactersRemoved
  }
}
