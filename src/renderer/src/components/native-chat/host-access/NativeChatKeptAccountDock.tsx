import { useMemo } from 'react'
import { AlertCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { KeptChatAccount } from '../../../../../shared/rpc-contract/accounts/account-rpc-results'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  NativeChatDockJoinedCardFrame,
  NativeChatDockJoinedCardOverride
} from '../pane/dock/native-chat-dock-joined-card'
import { useStructuredAgentSessionHostPlace } from '../pane/ownership/use-structured-agent-session-host-label'
import { useManagedAccountSignIn } from './native-chat-managed-account-sign-in'
import type { KeptChat } from './use-kept-chat-account'

const ACCOUNT = '{account}'

/** One line in which only the account gives way: the words around it stay whole. */
function AccountText({ text, account }: { text: string; account: string }): React.JSX.Element {
  const [before, after] = text.split(ACCOUNT)
  return (
    <>
      <span className="shrink-0 whitespace-pre">{before}</span>
      <bdi className="min-w-[8ch] truncate" title={account}>
        {account}
      </bdi>
      <span className="shrink-0 whitespace-pre">{after}</span>
    </>
  )
}

/** Above the message box while the chat's own account is gone or signed out. */
export function NativeChatKeptAccountDock({
  kept,
  target,
  children
}: {
  kept: KeptChat
  target: RuntimeClientTarget
  children: React.ReactNode
}): React.JSX.Element {
  const { account, sending, send } = kept
  const card = useMemo(
    () =>
      account ? (
        <NativeChatDockJoinedCardFrame>
          <div className="flex min-h-8 min-w-0 items-center gap-2 py-[3px] pr-2.5 pl-3.5">
            <AlertCircle aria-hidden className="size-3.5 shrink-0 text-status-warning-foreground" />
            {account.state === 'removed' ? (
              <RemovedAccount account={account} sending={sending} onSend={send} />
            ) : (
              <SignedOutAccount account={account} target={target} />
            )}
          </div>
        </NativeChatDockJoinedCardFrame>
      ) : null,
    [account, sending, send, target]
  )
  return <NativeChatDockJoinedCardOverride card={card}>{children}</NativeChatDockJoinedCardOverride>
}

function RemovedAccount({
  account,
  sending,
  onSend
}: {
  account: KeptChatAccount
  sending: boolean
  onSend: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const name = account.label ?? t('accounts.claude.systemDefault', 'System default')
  return (
    <>
      <p className="flex-[1_0_auto] select-text py-px leading-5 whitespace-nowrap text-foreground">
        {t('components.native-chat.keptAccount.removed', 'Account removed')}
      </p>
      <Button
        type="button"
        size="xs"
        variant="outline-strong"
        className="min-w-0 shrink"
        disabled={sending}
        onClick={onSend}
      >
        {sending ? <LoadingSpinner className="size-3" /> : null}
        <span className="flex min-w-0">
          <AccountText
            text={t('components.native-chat.keptAccount.sendWith', 'Send with {{account}}', {
              account: ACCOUNT
            })}
            account={name}
          />
        </span>
      </Button>
    </>
  )
}

function SignedOutAccount({
  account,
  target
}: {
  account: KeptChatAccount
  target: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const local = target.kind === 'local'
  const host = useStructuredAgentSessionHostPlace(target)
  const signIn = useManagedAccountSignIn('claude', local ? account.accountId : null, null, 0)
  const text = local
    ? t('components.native-chat.signInNotice.notSignedInOnAccount', '{{account}} is signed out.', {
        account: ACCOUNT
      })
    : t('components.native-chat.keptAccount.signInOnHost', 'Sign in to {{account}} on {{host}}.', {
        account: ACCOUNT,
        host
      })
  return (
    <>
      <p className="flex min-w-0 flex-1 overflow-hidden select-text py-px leading-5 text-foreground">
        <AccountText text={text} account={account.label ?? ''} />
      </p>
      {signIn ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="xs"
              variant="outline-strong"
              disabled={signIn.signingIn}
              onClick={signIn.signIn}
            >
              {signIn.signingIn ? <LoadingSpinner className="size-3" /> : null}
              {signIn.signingIn
                ? t('components.native-chat.claudeSignIn.signingIn', 'Signing in…')
                : t('components.native-chat.signInNotice.signIn', 'Sign in')}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {t(
              'components.native-chat.signInNotice.signsInClaudeAccount',
              'Signs in this Claude account'
            )}
          </TooltipContent>
        </Tooltip>
      ) : null}
    </>
  )
}
