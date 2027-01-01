import { useEffect } from 'react'
import type { VoiceSettings } from '#shared/speech/speech-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { captureDictationContext } from './dictation-context'

const REFRESH_DEBOUNCE_MS = 250

/** Pre-warms dynamic workspace dictation vocabulary when switching worktrees, hosts, or active tabs. */
export function useDictationVocabularyRefresh(voice: VoiceSettings | undefined): void {
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const activeTabId = useAppStoreKey('activeTabId')
  const activeExecutionHostId = useAppStoreKey('activeWorkspaceExecutionHostId')
  const enabled = Boolean(voice?.enabled && voice.dictationWorkspaceVocabulary !== false)

  useEffect(() => {
    if (!enabled || !activeWorktreeId || !window.api.speech.refreshDictationVocabulary) {
      return
    }
    const timer = setTimeout(() => {
      void window.api.speech
        .refreshDictationVocabulary?.(captureDictationContext())
        .catch(() => undefined)
    }, REFRESH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [enabled, activeWorktreeId, activeTabId, activeExecutionHostId])
}
