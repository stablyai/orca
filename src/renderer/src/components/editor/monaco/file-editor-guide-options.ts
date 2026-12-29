import { useMemo } from 'react'
import type { editor } from 'monaco-editor'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { EditorBracketGuideMode } from '#shared/editor/appearance/editor-guide-settings-types'
import { isEditorRulers } from '#shared/editor/editor-rulers'

const MONACO_GUIDE_MODES: Record<EditorBracketGuideMode, boolean | 'active'> = {
  off: false,
  active: 'active',
  all: true
}

/** Only file editors honor these; diffs and notebook cells keep their own guides. */
export function useFileEditorGuideOptions(): Pick<editor.IEditorOptions, 'guides' | 'rulers'> {
  const bracketPairs = useAppStoreKey('settings', (s) => s?.editorBracketPairGuides ?? 'off')
  const horizontal = useAppStoreKey('settings', (s) => s?.editorHorizontalBracketGuides ?? 'active')
  const highlightActive = useAppStoreKey(
    'settings',
    (s) => s?.editorHighlightActiveBracketPair !== false
  )
  const indentation = useAppStoreKey('settings', (s) => s?.editorIndentGuides !== false)
  const rulers = useAppStoreKey('settings', (s) => s?.editorRulers)
  return useMemo(
    () => ({
      guides: {
        bracketPairs: MONACO_GUIDE_MODES[bracketPairs],
        bracketPairsHorizontal: MONACO_GUIDE_MODES[horizontal],
        highlightActiveBracketPair: highlightActive,
        indentation
      },
      rulers: isEditorRulers(rulers) ? rulers : []
    }),
    [bracketPairs, horizontal, highlightActive, indentation, rulers]
  )
}
