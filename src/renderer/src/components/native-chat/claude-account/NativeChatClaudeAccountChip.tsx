import { TriangleAlert, UserRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useOpenClaudeAccountSettings } from '@/components/status-bar/accounts/claude-account-card-sign-in'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AgentSessionClaudeAccount,
  AgentSessionClaudeAccountRef
} from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-claude-account'
import { getManagedAccountInlineLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import {
  claudeAccountChipName,
  claudeSystemDefaultChipName,
  type ClaudeAccountChipText
} from './native-chat-claude-account-chip-text'

type Names = { short: ClaudeAccountChipText; full: string }

function accountNames(ref: AgentSessionClaudeAccountRef, t: Translate): Names {
  if (ref.kind === 'managed') {
    return {
      short: claudeAccountChipName(ref),
      full: getManagedAccountInlineLabel(ref)
    }
  }
  if (ref.kind === 'other') {
    const removed = t('components.native-chat.claudeAccount.removed', 'Removed account')
    return { short: { lead: removed, tail: '' }, full: removed }
  }
  const system = t('components.native-chat.claudeAccount.systemDefault', 'System default')
  const short = claudeSystemDefaultChipName(system, ref.signedInAs, (account) =>
    t('components.native-chat.claudeAccount.systemDefaultShort', 'System default · {{account}}', {
      account
    })
  )
  return ref.signedInAs
    ? {
        short,
        full: t(
          'components.native-chat.claudeAccount.systemDefaultAs',
          'System default ({{account}})',
          { account: getManagedAccountInlineLabel(ref.signedInAs) }
        )
      }
    : { short, full: system }
}

/** The Claude account a chat runs on, beside the model; a chat whose history is in another
 *  account shows that account with a warning, before the send that would be refused. */
export type NativeChatClaudeAccountChipProps = {
  account: Extract<AgentSessionClaudeAccount, { status: 'ok' }>
  /** The host whose Settings → Claude Accounts the chip opens. */
  target: RuntimeClientTarget
}

export function NativeChatClaudeAccountChip({
  account,
  target
}: NativeChatClaudeAccountChipProps): React.JSX.Element {
  const t = useTranslate()
  const openAccountSettings = useOpenClaudeAccountSettings(target, true)
  const runsOn = accountNames(account.runsOn, t)
  const history = account.history ? accountNames(account.history, t) : null
  const shown = account.mismatch && history ? history : runsOn
  const names = { history: history?.full ?? '', account: runsOn.full }
  // A pinned chat ignores the host selection, so switching accounts in Settings can't continue it.
  const description = account.mismatch
    ? account.pinned
      ? t(
          'components.native-chat.claudeAccount.mismatchPinned',
          "This chat's history is in {{history}}, but the chat is pinned to {{account}}, so switching accounts won't continue it. Start a new chat, or change the bot's Claude account if a bot pins it.",
          names
        )
      : t(
          'components.native-chat.claudeAccount.mismatch',
          "This chat's history is in {{history}}, but it would start on {{account}}. Switch back to {{history}} to continue it.",
          names
        )
    : history
      ? t('components.native-chat.claudeAccount.runsOn', 'This chat runs on {{account}}.', {
          account: runsOn.full
        })
      : t('components.native-chat.claudeAccount.startsOn', 'This chat will start on {{account}}.', {
          account: runsOn.full
        })
  const Icon = account.mismatch ? TriangleAlert : UserRound
  // The model picker beside it stays plain; only a chat that would be refused takes warning color.
  const tone = account.mismatch ? 'text-status-warning-text' : undefined
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-claude-account-mismatch={account.mismatch || undefined}
          aria-label={t(
            'components.native-chat.claudeAccount.label',
            'Claude account: {{account}}',
            {
              account: shown.full
            }
          )}
          aria-description={description}
          className="max-w-52"
          onClick={openAccountSettings}
        >
          <span data-composer-label className={cn('flex min-w-0 items-center gap-1', tone)}>
            <Icon className="size-3 shrink-0" />
            {/* The tail (an email's domain) stays whole so accounts sharing a local part differ. */}
            <span className="flex min-w-0">
              <span className="min-w-0 shrink-[1000] truncate">{shown.short.lead}</span>
              {shown.short.tail ? (
                <span data-claude-account-tail className="min-w-0 truncate">
                  {shown.short.tail}
                </span>
              ) : null}
            </span>
          </span>
          <Icon data-composer-compact-icon className={cn('hidden size-3.5', tone)} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        <div className="max-w-64 break-words">{description}</div>
      </TooltipContent>
    </Tooltip>
  )
}
