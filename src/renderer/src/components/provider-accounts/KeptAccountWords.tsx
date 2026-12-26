import { AlertCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { KeptChatAccount } from '../../../../shared/rpc-contract/accounts/account-rpc-results'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useManagedAccountSignIn } from '../native-chat/host-access/native-chat-managed-account-sign-in'
import { useStructuredAgentSessionHostPlace } from '../native-chat/pane/ownership/use-structured-agent-session-host-label'

const ACCOUNT = '{account}'
const HOST = '{host}'

/** One line in which the names give way first, then the words around them. */
function NamedText({ text, names }: { text: string; names: Record<string, string> }) {
  return text.split(/(\{account\}|\{host\})/).map((part) =>
    part in names ? (
      <bdi key={part} className="min-w-[8ch] shrink-[999] truncate" title={names[part]}>
        {names[part]}
      </bdi>
    ) : (
      <span key={part} className="min-w-0 truncate whitespace-pre">
        {part}
      </span>
    )
  )
}

type KeptAccountWordsProps = {
  account: KeptChatAccount
  target: RuntimeClientTarget
  /** Above a chat's message box, or in a terminal's title bar. */
  place: 'chat' | 'terminal'
  busy: boolean
  onUse: () => void
}

/** What is wrong with the account a conversation kept, and the one thing that fixes it. */
export function KeptAccountWords(props: KeptAccountWordsProps): React.JSX.Element {
  return (
    <>
      <AlertCircle
        aria-hidden
        className={cn(
          'shrink-0 text-status-warning-foreground',
          props.place === 'chat' ? 'size-3.5' : 'size-3'
        )}
      />
      {props.account.state === 'removed' ? (
        <RemovedAccount {...props} />
      ) : (
        <SignedOutAccount {...props} />
      )}
    </>
  )
}

const textClass = (place: KeptAccountWordsProps['place']): string =>
  place === 'chat' ? 'py-px leading-5 text-foreground' : ''
const buttonSize = (place: KeptAccountWordsProps['place']) =>
  place === 'chat' ? 'xs' : 'xs-compact'

function RemovedAccount({ account, place, busy, onUse }: KeptAccountWordsProps): React.JSX.Element {
  const t = useTranslate()
  const name = account.label ?? t('accounts.claude.systemDefault', 'System default')
  return (
    <>
      <p
        data-kept-account-text=""
        className={cn(
          'min-w-0 grow shrink-[0.01] truncate select-text whitespace-nowrap',
          textClass(place)
        )}
      >
        {t('components.native-chat.keptAccount.removed', 'Account removed')}
      </p>
      <Button
        type="button"
        size={buttonSize(place)}
        variant="outline-strong"
        className="min-w-0 shrink"
        disabled={busy}
        onClick={onUse}
      >
        {busy ? <LoadingSpinner className="size-3" /> : null}
        <span className="flex min-w-0">
          <NamedText
            text={
              place === 'chat'
                ? t('components.native-chat.keptAccount.sendWith', 'Send with {{account}}', {
                    account: ACCOUNT
                  })
                : t(
                    'components.native-chat.keptAccount.continueWith',
                    'Continue with {{account}}',
                    { account: ACCOUNT }
                  )
            }
            names={{ [ACCOUNT]: name }}
          />
        </span>
      </Button>
    </>
  )
}

function SignedOutAccount({ account, target, place }: KeptAccountWordsProps): React.JSX.Element {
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
        host: HOST
      })
  return (
    <>
      <p
        data-kept-account-text=""
        className={cn('flex min-w-0 flex-1 overflow-hidden select-text', textClass(place))}
      >
        <NamedText text={text} names={{ [ACCOUNT]: account.label ?? '', [HOST]: host }} />
      </p>
      {signIn ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size={buttonSize(place)}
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
