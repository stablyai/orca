import { Suspense, useSyncExternalStore } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { claudeAccountMovePromptStore } from '@/lib/provider-accounts/claude-account-switch-prompt'
import {
  answerAntigravityAccountSwitchPrompt,
  getAntigravityAccountSwitchPrompt,
  subscribeAntigravityAccountSwitchPrompt
} from '@/lib/provider-accounts/antigravity-account-switch-prompt'
import {
  antigravityAccountSwitchCopy,
  type AccountSwitchAgent
} from '@/lib/provider-accounts/account-switch-copy'

const AccountSwitchPromptDialog = lazy(() => import('./AccountSwitchPromptDialog'))

const AccountMoveDialog = lazy(() => import('./AccountMoveDialog'))

/** The question an account switch asks about the agent's sessions still on another account. */
export default function AccountSwitchDialog({
  agent
}: {
  agent: AccountSwitchAgent
}): React.JSX.Element | null {
  return agent === 'claude' ? <ClaudeMoveDialog /> : <AntigravitySwitchDialog />
}

function ClaudeMoveDialog(): React.JSX.Element | null {
  const { subscribe, get } = claudeAccountMovePromptStore
  const prompt = useSyncExternalStore(subscribe, get, get)
  return prompt ? (
    <Suspense fallback={null}>
      <AccountMoveDialog key={prompt.id} prompt={prompt} />
    </Suspense>
  ) : null
}

function AntigravitySwitchDialog(): React.JSX.Element | null {
  const t = useTranslate()
  const prompt = useSyncExternalStore(
    subscribeAntigravityAccountSwitchPrompt,
    getAntigravityAccountSwitchPrompt,
    getAntigravityAccountSwitchPrompt
  )
  // Reset selections and the preference checkbox for each new switch prompt.
  return prompt ? (
    <Suspense fallback={null}>
      <AccountSwitchPromptDialog
        key={prompt.id}
        prompt={prompt}
        copy={antigravityAccountSwitchCopy(t)}
        onAnswer={answerAntigravityAccountSwitchPrompt}
      />
    </Suspense>
  ) : null
}
