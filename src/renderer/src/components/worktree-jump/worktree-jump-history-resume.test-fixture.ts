import { useAppStore } from '@/store'
import type { AiVaultPrepareSessionResumeResult } from '../../../../shared/ai-vault/resume/ai-vault-resume-preparation'

export function fixtureHistoryResume(signal: AbortSignal) {
  const data = document.documentElement.dataset
  let pending: ReturnType<typeof Promise.withResolvers<void>> | undefined
  let frame = 0
  const clear = () => {
    pending?.reject(new Error('Fixture disposed'))
    cancelAnimationFrame(frame)
    delete data.fixtureHistoryResumeStarted
    delete data.fixtureHistoryResumeSettled
    delete data.fixtureHistoryResumeTabCount
  }
  signal.addEventListener('abort', clear, { once: true })
  document.addEventListener('fixture-history-release-resume', () => pending?.resolve(), { signal })
  return async (): Promise<AiVaultPrepareSessionResumeResult> => {
    data.fixtureHistoryResumeStarted = 'true'
    pending = Promise.withResolvers<void>()
    await pending.promise
    pending = undefined
    frame = requestAnimationFrame(() => {
      if (signal.aborted) {
        return
      }
      const tabs = useAppStore.getState().unifiedTabsByWorktree
      data.fixtureHistoryResumeTabCount = String(Object.values(tabs).flat().length)
      data.fixtureHistoryResumeSettled = 'true'
    })
    return { useRealCodexHome: false }
  }
}
