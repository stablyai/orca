import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import { attachClosedEditorTabCleanup } from './closed-editor-tab-controller'

/**
 * Eagerly tracks closed editor/diff tabs using the registry's URI factory (zero Monaco boot import),
 * so model detach listeners, diff/Changes cleanup, and kept-buffer ownership never fail on lazy chunk loads.
 */
export function useClosedEditorTabCleanup(): void {
  useEffect(() => attachClosedEditorTabCleanup(useAppStore), [])
}
