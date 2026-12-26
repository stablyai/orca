import { Suspense, useSyncExternalStore } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { claudeAccountMovePromptStore } from '@/lib/provider-accounts/claude-account-move-prompt'
import {
  answerClaudeAccountSwitchPrompt,
  getClaudeAccountSwitchPrompt,
  subscribeClaudeAccountSwitchPrompt
} from '@/lib/provider-accounts/claude-account-switch-prompt'
import {
  answerAntigravityAccountSwitchPrompt,
  getAntigravityAccountSwitchPrompt,
  subscribeAntigravityAccountSwitchPrompt
} from '@/lib/provider-accounts/antigravity-account-switch-prompt'
import {
  antigravityAccountSwitchCopy,
  claudeAccountSwitchCopy,
  type AccountSwitchAgent
} from '@/lib/provider-accounts/account-switch-copy'

const AccountSwitchPromptDialog = lazy(() => import('./AccountSwitchPromptDialog'))
const AccountMoveDialog = lazy(() => import('./AccountMoveDialog'))

const PROMPTS = {
  claude: {
    get: getClaudeAccountSwitchPrompt,
    subscribe: subscribeClaudeAccountSwitchPrompt,
    answer: answerClaudeAccountSwitchPrompt,
    copy: claudeAccountSwitchCopy
  },
  antigravity: {
    get: getAntigravityAccountSwitchPrompt,
    subscribe: subscribeAntigravityAccountSwitchPrompt,
    answer: answerAntigravityAccountSwitchPrompt,
    copy: antigravityAccountSwitchCopy
  }
} satisfies Record<AccountSwitchAgent, unknown>

/** The question an account switch asks about the agent's sessions still on another account. */
export default function AccountSwitchDialog({
  agent
}: {
  agent: AccountSwitchAgent
}): React.JSX.Element {
  return (
    <>
      {agent === 'claude' && <ClaudeMoveDialog />}
      <SwitchPromptDialog agent={agent} />
    </>
  )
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

function SwitchPromptDialog({ agent }: { agent: AccountSwitchAgent }): React.JSX.Element | null {
  const t = useTranslate()
  const source = PROMPTS[agent]
  const prompt = useSyncExternalStore(source.subscribe, source.get, source.get)
  // Reset selections and the preference checkbox for each new switch prompt.
  return prompt ? (
    <Suspense fallback={null}>
      <AccountSwitchPromptDialog
        key={prompt.id}
        prompt={prompt}
        copy={source.copy(t)}
        onAnswer={source.answer}
      />
    </Suspense>
  ) : null
}
