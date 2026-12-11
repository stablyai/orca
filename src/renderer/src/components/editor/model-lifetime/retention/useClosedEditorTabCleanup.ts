import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import { attachClosedEditorTabCleanup } from './closed-editor-tab-controller'
import { attachInactiveMonacoModelLru } from './inactive-monaco-model-lru'

export function useClosedEditorTabCleanup(): void {
  useEffect(() => {
    const detachClosed = attachClosedEditorTabCleanup(useAppStore)
    const detachLru = attachInactiveMonacoModelLru(useAppStore)
    return () => {
      detachLru()
      detachClosed()
    }
  }, [])
}
