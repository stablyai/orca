import { useSavedHostSignIn } from './NativeChatSignInRow'
import { useContext, useMemo } from 'react'
import { AlertCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { KeptChatAccount } from '#shared/rpc-contract/accounts/account-rpc-results'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  NativeChatDockJoinedCardFrame,
  NativeChatDockJoinedCardContext
} from '../pane/dock/native-chat-dock-joined-card'
import { useStructuredAgentSessionHostPlace } from '../pane/ownership/use-structured-agent-session-host-label'
import { useManagedAccountSignIn } from './native-chat-managed-account-sign-in'
import { NativeChatUsageLimitActionsProvider } from '../usage/NativeChatUsageLimitActions'
import type { KeptChat } from './use-kept-chat-account'

const ACCOUNT = '{account}'
const HOST = '{host}'

type Words = { text: string; names: Record<string, string>; flows?: boolean }
/** One line in which the names give way first, then the words around them. `flows`: plain text instead. */
function NamedText({ text, names, flows }: Words) {
  return text.split(/(\{account\}|\{host\})/).map((part) =>
    part in names ? (
      <bdi
        key={part}
        className={cn(
          !flows && 'shrink-[999] truncate',
          !flows && (names[part].length < 8 ? 'shrink-0' : 'min-w-[8ch]')
        )}
        title={names[part]}
      >
        {names[part]}
      </bdi>
    ) : (
      <span key={part} className={flows ? undefined : 'min-w-0 truncate whitespace-pre'}>
        {part}
      </span>
    )
  )
}

/** The chat's dock, with its account's line where the usage-limit card would be. */
export function NativeChatKeptAccountDock({
  kept,
  children,
  ...dock
}: Parameters<typeof NativeChatUsageLimitActionsProvider>[0] & { kept: KeptChat }) {
  const { account } = kept
  const card = account ? (
    <NativeChatDockJoinedCardFrame>
      <div className="flex min-h-8 min-w-0 flex-wrap items-center gap-2 py-[3px] pr-2.5 pl-3.5">
        <AlertCircle aria-hidden className="size-3.5 shrink-0 text-status-warning-foreground" />
        {account.state === 'removed' ? (
          <Removed {...kept} account={account} />
        ) : (
          <SignedOut account={account} target={dock.pane.target} />
        )}
      </div>
    </NativeChatDockJoinedCardFrame>
  ) : null
  return (
    <NativeChatUsageLimitActionsProvider {...dock}>
      <JoinedCard card={card}>{children}</JoinedCard>
    </NativeChatUsageLimitActionsProvider>
  )
}

function JoinedCard({ card, children }: { card: React.ReactNode; children: React.ReactNode }) {
  const joined = useContext(NativeChatDockJoinedCardContext)
  const value = useMemo(
    () => (joined && card ? { target: joined.target, card } : joined),
    [joined, card]
  )
  return <NativeChatDockJoinedCardContext value={value}>{children}</NativeChatDockJoinedCardContext>
}

function Removed({ account, sending, send }: KeptChat & { account: KeptChatAccount }) {
  const t = useTranslate()
  const name = account.label ?? t('accounts.managedData.system', 'System default')
  return (
    <>
      <p className="min-w-0 grow shrink-[0.01] truncate select-text py-px leading-5 whitespace-nowrap text-foreground">
        {t('components.native-chat.keptAccount.removed', 'Account removed')}
      </p>
      <Button
        type="button"
        size="xs"
        variant="outline-strong"
        className="min-w-0 shrink"
        disabled={sending}
        onClick={send}
      >
        {sending ? <LoadingSpinner className="size-3" /> : null}
        <span className="flex min-w-0">
          <NamedText
            text={t('components.native-chat.keptAccount.sendWith', 'Send with {{account}}', {
              account: ACCOUNT
            })}
            names={{ [ACCOUNT]: name }}
          />
        </span>
      </Button>
    </>
  )
}

function SignedOut({ account, target }: { account: KeptChatAccount; target: RuntimeClientTarget }) {
  const t = useTranslate()
  const local = target.kind === 'local'
  const host = useStructuredAgentSessionHostPlace(target)
  const managed = useManagedAccountSignIn('claude', local ? account.accountId : null, null, 0)
  const remote = useSavedHostSignIn(local ? null : target, account.accountId, host)
  const signIn = remote ?? managed
  const text = local
    ? t('components.native-chat.signInNotice.notSignedInOnAccount', '{{account}} is signed out.', {
        account: ACCOUNT
      })
    : remote?.prompt
      ? t(
          'components.native-chat.keptAccount.signInOnHost',
          'Sign in to {{account}} on {{host}}.',
          {
            account: ACCOUNT,
            host: HOST
          }
        )
      : t(
          'components.native-chat.keptAccount.signedOutOnHost',
          '{{account}} is signed out on {{host}}.',
          { account: ACCOUNT, host: HOST }
        )
  return (
    <>
      <p
        className={cn(
          'min-w-0 flex-1 select-text py-px leading-5 text-foreground',
          // With a computer's name too, a narrow chat needs a second line.
          local ? 'flex overflow-hidden' : '[overflow-wrap:anywhere]'
        )}
      >
        <NamedText
          text={text}
          names={{ [ACCOUNT]: account.label ?? '', [HOST]: host }}
          flows={!local}
        />
      </p>
      {remote?.prompt && <div className="order-last w-full">{remote.prompt}</div>}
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
