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
import type { KeptChat } from '#shared/agent-session/view/kept-chat-account-hooks'

const ACCOUNT = '{account}'
const HOST = '{host}'

type Words = {
  text: string
  names: Record<string, string>
  place: KeptAccountWordsProps['place']
  flows?: boolean
}
/** One line in which the names give way first, then the words around them. `flows`: plain text instead. */
function NamedText({ text, names, place, flows }: Words) {
  return text.split(/(\{account\}|\{host\})/).map((part) =>
    part in names ? (
      <bdi
        key={part}
        className={
          flows
            ? undefined
            : cn(
                // The title bar sizes the line by its shortest form, so this one may break anywhere.
                place === 'chat'
                  ? 'shrink-[999] truncate'
                  : 'line-clamp-1 shrink-[99999] break-all whitespace-normal',
                names[part].length < 8 ? 'shrink-0' : 'min-w-[8ch]'
              )
        }
        title={names[part]}
      >
        {names[part]}
      </bdi>
    ) : (
      <span
        key={part}
        className={
          flows
            ? undefined
            : cn(place === 'chat' ? 'min-w-0 truncate' : 'shrink-0', 'whitespace-pre')
        }
      >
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
        <KeptAccountWords
          account={account}
          target={dock.pane.target}
          place="chat"
          busy={kept.sending}
          onUse={kept.send}
        />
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
      <span data-kept-account-icon="" className="shrink-0 text-status-warning-foreground">
        <AlertCircle aria-hidden className={props.place === 'chat' ? 'size-3.5' : 'size-3'} />
      </span>
      {props.account.state === 'removed' ? <Removed {...props} /> : <SignedOut {...props} />}
    </>
  )
}

const textClass = (place: KeptAccountWordsProps['place']): string =>
  place === 'chat' ? 'py-px leading-5 text-foreground' : ''
const buttonSize = (place: KeptAccountWordsProps['place']) =>
  place === 'chat' ? 'xs' : 'xs-compact'

function Removed({ account, place, busy, onUse }: KeptAccountWordsProps): React.JSX.Element {
  const t = useTranslate()
  const name = account.label ?? t('accounts.managedData.system', 'System default')
  return (
    <>
      <p
        data-kept-account-text=""
        className={cn(
          'grow select-text whitespace-nowrap',
          place === 'chat' ? 'min-w-0 shrink-[0.01] truncate' : 'shrink-0',
          textClass(place)
        )}
      >
        {t('components.native-chat.keptAccount.removed', 'Account removed')}
      </p>
      <Button
        type="button"
        size={buttonSize(place)}
        variant="outline-strong"
        // In the title bar never narrower than its words and a short address.
        className={place === 'chat' ? 'min-w-0 shrink' : 'shrink-[99999]'}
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
            place={place}
          />
        </span>
      </Button>
    </>
  )
}

function SignedOut({ account, target, place }: KeptAccountWordsProps): React.JSX.Element {
  const t = useTranslate()
  const local = target.kind === 'local'
  const host = useStructuredAgentSessionHostPlace(target)
  const managed = useManagedAccountSignIn('claude', local ? account.accountId : null, null, 0)
  const remote = useSavedHostSignIn(local ? null : target, account.accountId, host)
  const signIn = remote ?? managed
  const box =
    place === 'chat'
      ? 'order-last w-full'
      : 'absolute inset-x-0 top-full bg-popover whitespace-normal text-foreground select-text'
  // With a computer's name too, a narrow chat needs a second line; a title bar has only one.
  const flows = !local && (place === 'chat' || !!remote?.prompt)
  const names = { [ACCOUNT]: account.label ?? '', [HOST]: host }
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
        data-kept-account-text=""
        className={cn(
          'flex-1 select-text',
          place === 'chat'
            ? ['min-w-0', flows ? '[overflow-wrap:anywhere]' : 'flex overflow-hidden']
            : ['basis-auto', flows ? 'line-clamp-1 break-all whitespace-normal' : 'flex'],
          textClass(place)
        )}
      >
        <NamedText text={text} names={names} place={place} flows={flows} />
      </p>
      {remote?.prompt ? (
        <div className={box}>{remote.prompt}</div>
      ) : signIn ? (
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
