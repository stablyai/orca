import { Suspense, useSyncExternalStore } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import {
  answerManualAccountSwitchPrompt,
  getManualAccountSwitchPrompt,
  subscribeManualAccountSwitchPrompt
} from '@/lib/provider-accounts/manual-account-switch-prompt'

const ManualAccountSwitchDialog = lazy(() => import('./ManualAccountSwitchDialog'))

/** The one question a manual account switch asks about running chats and terminals. */
export default function AccountSwitchDialog(): React.JSX.Element | null {
  const prompt = useSyncExternalStore(
    subscribeManualAccountSwitchPrompt,
    getManualAccountSwitchPrompt,
    getManualAccountSwitchPrompt
  )
  // Reset the checkbox for each new question.
  return prompt ? (
    <Suspense fallback={null}>
      <ManualAccountSwitchDialog
        key={prompt.result.askId}
        prompt={prompt}
        onAnswer={answerManualAccountSwitchPrompt}
      />
    </Suspense>
  ) : null
}
