// Which of its computer's saved accounts a bot runs on; absent for an agent with none to choose from.
import { useEffect, useState } from 'react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import {
  BOT_ACCOUNTS_UNREADABLE,
  type BotAccountProviderChoice
} from '#shared/bots/settings/bot-accounts'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { Bot } from '#shared/bot-types'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'

const DEFAULT_VALUE = '__default__'
const MISSING_VALUE = '__missing__'

/** Read from the bot's own computer; empty until it answers, and from one too old to have accounts. */
function useBotAccountProviders({ hostId }: Bot): readonly BotAccountProviderChoice[] {
  const [providers, setProviders] = useState<readonly BotAccountProviderChoice[]>([])
  useEffect(() => {
    let live = true
    callBotRpc<RpcResultByMethod['bots.accounts.list']>({ hostId }, 'bots.accounts.list').then(
      (answer) => live && setProviders(answer.providers),
      () => live && setProviders([])
    )
    return () => {
      live = false
    }
  }, [hostId])
  return providers
}

export function BotAccountRow({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element | null {
  const t = useTranslate()
  const choice = useBotAccountProviders(bot).find(({ agents }) => agents.includes(bot.agent))
  if (!choice) {
    return null
  }
  const { provider, label, accounts } = choice
  const unreadable = bot.accounts !== undefined && BOT_ACCOUNTS_UNREADABLE in bot.accounts
  const chosen = unreadable ? null : bot.accounts?.[provider]
  if (accounts.length === 0 && chosen === undefined) {
    return null
  }
  const found = accounts.find(({ id }) => id === chosen)
  const title = t('settings.bots.account', '{{provider}} account', { provider: label })
  return (
    <div className="flex flex-col gap-2 px-3 py-2.5">
      <div className="min-w-0 text-[13px]">
        <div className="font-medium leading-[18px]">{title}</div>
        <p className="text-xs leading-4 text-muted-foreground">
          {chosen === undefined
            ? t('settings.bots.accountDefaultDetail', 'Uses the account selected on its computer.')
            : found && !found.unavailable
              ? t(
                  'settings.bots.accountOwnDetail',
                  'This bot and its workers always use this account.'
                )
              : t(
                  'settings.bots.accountUnavailableDetail',
                  'This account can’t be used, so the bot won’t start. Choose another one.'
                )}
        </p>
      </div>
      <Select
        value={chosen === undefined ? DEFAULT_VALUE : (found?.id ?? MISSING_VALUE)}
        onValueChange={(value) =>
          void update({ account: { provider, account: value === DEFAULT_VALUE ? null : value } })
        }
      >
        <SelectTrigger aria-label={title} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={DEFAULT_VALUE}>
            {t('settings.bots.accountDefault', 'Default')}
          </SelectItem>
          {accounts.map((account) => (
            <SelectItem
              key={account.id}
              value={account.id}
              disabled={account.unavailable !== undefined}
            >
              {account.unavailable
                ? t('settings.bots.accountUnavailableOption', '{{account}} (unavailable)', {
                    account: account.label
                  })
                : account.label}
            </SelectItem>
          ))}
          {chosen !== undefined && !found ? (
            <SelectItem value={MISSING_VALUE} disabled>
              {t('settings.bots.accountMissing', 'Account not found')}
            </SelectItem>
          ) : null}
        </SelectContent>
      </Select>
    </div>
  )
}
