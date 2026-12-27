import {
  getMarkdownViewModes,
  type MarkdownPreviewTarget
} from '@/lib/editor/view-state/markdown-view-modes'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'
import type { EditorToggleValue } from './EditorViewToggle'

// Expose Changes alongside language modes in one control; diff/conflict tabs already provide review surfaces.
const CODE_EDIT_TOGGLE_MODES = ['edit', 'changes'] as const satisfies readonly EditorToggleValue[]

export function getEditorToggleModes(target: MarkdownPreviewTarget): readonly EditorToggleValue[] {
  const languageModes = getMarkdownViewModes(target)
  // Notebook source/Changes would expose raw JSON and fails for restored external notebooks.
  if (target.mode !== 'edit' || target.language === 'notebook') {
    return languageModes
  }
  if (languageModes.length > 0) {
    return [...languageModes, 'changes']
  }
  return CODE_EDIT_TOGGLE_MODES
}

export function canOpenMarkdownPreview(target: MarkdownPreviewTarget): boolean {
  return target.language === 'markdown' && target.mode === 'edit'
}

export function isMarkdownPreviewShortcut(
  event: KeyboardEvent,
  platform: NodeJS.Platform,
  keybindings?: KeybindingOverrides
): boolean {
  return keybindingMatchesAction('editor.markdownPreview', event, platform, keybindings)
}
