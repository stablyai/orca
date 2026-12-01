// The saved Codex account a bot's new Codex chats and workers start on; a chat keeps the one it started on.
import { useEffect, useState } from 'react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { CodexManagedAccountSummary } from '../../../../../shared/agent-accounts/managed-account-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { botCodexAccountChoice } from './bot-codex-account-choice'

const FOLLOW_SELECTION = 'follow-selection'

/** Only this computer's host accounts: a bot elsewhere, or a WSL home, has none it could run on. */
export function BotCodexAccountSetting({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element | null {
  const t = useTranslate()
  // null while loading; 'failed' when the list could not be read.
  const [listing, setListing] = useState<CodexManagedAccountSummary[] | 'failed' | null>(null)
  const local = bot.hostId === 'local'
  useEffect(() => {
    if (!local) {
      return
    }
    let live = true
    void window.api.codexAccounts
      .list()
      .then((listed) => live && setListing(listed.accounts))
      .catch(() => live && setListing('failed'))
    return () => {
      live = false
    }
  }, [local, bot.codexAccountId])
  const choice = botCodexAccountChoice(local ? listing : null, bot.codexAccountId)
  if (choice.kind === 'hidden') {
    return null
  }
  const listed = choice.kind === 'ready' ? choice.accounts : []
  const assigned = bot.codexAccountId ?? FOLLOW_SELECTION
  const missing = choice.kind === 'ready' && choice.missing
  return (
    <div className="flex flex-col gap-2">
      <div className="min-w-0 text-[13px]">
        <div className="font-medium leading-[18px]">
          {t('settings.bots.codexAccount', 'Codex account')}
        </div>
        <p className="text-xs leading-4 text-muted-foreground">
          {t(
            'settings.bots.codexAccountDescription',
            'Used by new Codex conversations and workers this bot starts. Each conversation keeps the account it started on.'
          )}
        </p>
      </div>
      <Select
        value={choice.kind === 'unavailable' ? undefined : assigned}
        disabled={choice.kind === 'unavailable'}
        onValueChange={(value) =>
          void update({ codexAccountId: value === FOLLOW_SELECTION ? null : value })
        }
      >
        <SelectTrigger
          size="sm"
          className="w-64 max-w-full"
          aria-label={t('settings.bots.codexAccount', 'Codex account')}
        >
          <SelectValue
            placeholder={t('settings.bots.codexAccountUnavailableValue', 'Unavailable')}
          />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={FOLLOW_SELECTION}>
            {t('settings.bots.codexAccountFollowSelection', 'Same as the selected account')}
          </SelectItem>
          {listed.map((account) => (
            <SelectItem key={account.id} value={account.id}>
              {account.displayName ?? account.email}
            </SelectItem>
          ))}
          {missing ? (
            <SelectItem value={bot.codexAccountId!} disabled>
              {t('settings.bots.codexAccountMissing', 'Removed account')}
            </SelectItem>
          ) : null}
        </SelectContent>
      </Select>
      {choice.kind === 'unavailable' ? (
        <p className="text-xs leading-4 text-muted-foreground">
          {t(
            'settings.bots.codexAccountUnavailable',
            'Codex accounts could not be read. The assigned account is kept.'
          )}
        </p>
      ) : null}
    </div>
  )
}
