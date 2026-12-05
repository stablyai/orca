import {
  readSparsePresetDirectories,
  readSparsePresetNameProblem
} from '../../../../shared/worktree/creation/sparse-preset-draft-rules'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export type SparsePresetDirectoryParseResult = {
  directories: string[]
  error: string | null
}

export function parseSparsePresetDirectories(
  value: string,
  t: Translate = translate
): SparsePresetDirectoryParseResult {
  const { directories, problem } = readSparsePresetDirectories(value)
  return {
    directories,
    error:
      problem === 'directory-required'
        ? t('auto.lib.sparse.preset.draft.efc05d1820', 'Add at least one directory.')
        : problem === 'repo-relative-required'
          ? t(
              'auto.lib.sparse.preset.draft.5915a0a1f6',
              'Use repo-relative directories, not root, absolute paths, or parent segments.'
            )
          : null
  }
}

export function validateSparsePresetName(
  name: string,
  presets: readonly { id: string; name: string }[],
  presetId?: string,
  t: Translate = translate
): string | null {
  const problem = readSparsePresetNameProblem(name, presets, presetId)
  switch (problem?.kind) {
    case 'required':
      return t('sparsePreset.nameRequired', 'Name is required.')
    case 'too-long':
      return t('sparsePreset.nameTooLong', 'Name must be 80 characters or fewer.')
    case 'exists':
      return t('sparsePreset.nameExists', 'A preset named “{{name}}” already exists.', {
        name: problem.name
      })
    case undefined:
      return null
  }
}

export type SparsePresetDraftState = 'idle' | 'editing' | 'unsaved'

export function resolveSparsePresetDraftState(
  draft: { mode: 'new' | 'edit'; presetId?: string; name: string; directoriesText: string } | null,
  presets: readonly { id: string; name: string; directories: readonly string[] }[],
  submitting: boolean
): SparsePresetDraftState {
  if (!draft) {
    return 'idle'
  }
  if (submitting) {
    return 'unsaved'
  }
  if (draft.mode === 'new') {
    return draft.name.trim().length > 0 || draft.directoriesText.trim().length > 0
      ? 'unsaved'
      : 'editing'
  }
  const original = draft.presetId ? presets.find((preset) => preset.id === draft.presetId) : null
  if (!original) {
    return 'unsaved'
  }
  return draft.name !== original.name || draft.directoriesText !== original.directories.join('\n')
    ? 'unsaved'
    : 'editing'
}

export function dismissVisibleSparsePresetEditor(container: HTMLElement | null): boolean {
  const editor = container?.querySelector('[data-sparse-preset-editor]')
  if (!(editor instanceof HTMLElement)) {
    return false
  }
  if (
    editor.offsetParent === null ||
    editor.closest('[inert]') ||
    editor.closest('[aria-hidden="true"]') ||
    editor.closest('.hidden')
  ) {
    return false
  }
  const style = getComputedStyle(editor)
  if (style.display === 'none' || style.visibility === 'hidden') {
    return false
  }
  const rect = editor.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) {
    return false
  }
  editor.dispatchEvent(new CustomEvent('orca:dismiss-sparse-editor'))
  return true
}

export function focusSparseSearchIfOwned(
  content: HTMLElement | null,
  trigger: HTMLElement | null
): void {
  const active = document.activeElement
  if (
    content &&
    (!active || active === document.body || active === trigger || content.contains(active))
  ) {
    content.querySelector<HTMLInputElement>('[data-slot="command-input"]')?.focus()
  }
}

export function focusSparseNameIfOwned(
  input: HTMLInputElement | null,
  trigger: HTMLElement | null,
  popoverContent?: HTMLElement | null
): void {
  if (!input) {
    return
  }
  const active = document.activeElement
  const editor = input.closest('[data-sparse-preset-editor]')
  if (
    !active ||
    active === document.body ||
    active === trigger ||
    popoverContent?.contains(active) ||
    editor?.contains(active)
  ) {
    input.focus()
    input.select()
    editor?.scrollIntoView({ block: 'start' })
  }
}
