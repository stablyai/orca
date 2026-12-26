// @protected-copy: drawn inside the security-surface setup dialog
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotDiscord } from '@/lib/bot-discord-state'
import type { Bot } from '../../../../../shared/bot-types'
import { BOT_DISCORD_OFF } from '../../../../../shared/connector-bot-discord-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../../../shared/connector-bot-slack-contract'
import { BotHostSignInButton } from '../hosts/BotHostSignInButton'
import { botDiscordErrorMessage } from './bot-discord-copy'
import type { BotDiscordSetupStep } from './discord-setup-step'

/** Why setup cannot go on, with the way out when there is one. */
export function DiscordSetupProblem({
  bot,
  hostName,
  step,
  onClose
}: {
  bot: Bot
  hostName: string | null
  step: Extract<BotDiscordSetupStep, { kind: 'cap' | 'failed' }>
  onClose: () => void
}) {
  const t = useTranslate()
  const retryable =
    step.kind === 'failed' && step.code !== BOT_DISCORD_OFF && step.code !== 'discord_not_allowed'
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {step.kind === 'cap'
          ? t(
              'bots.discord.setup.workspaceCap',
              '{{name}} is using {{used}} of {{limit}} connector workspace slots across Linear, GitHub, and Discord (Discord also uses 1 slot for direct messages). Remove a workspace before adding another server.',
              { name: bot.name, used: step.used, limit: step.limit }
            )
          : botDiscordErrorMessage(step.code, hostName)}
      </p>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          {t('bots.discord.setup.close', 'Close')}
        </Button>
        {step.kind === 'failed' && step.code === BOT_SLACK_DESKTOP_ERRORS.signedOut ? (
          <BotHostSignInButton bot={bot} onClose={onClose} />
        ) : (
          retryable && (
            <Button onClick={() => void refreshBotDiscord(bot.hostId)}>
              {t('bots.discord.setup.retry', 'Try again')}
            </Button>
          )
        )}
      </DialogFooter>
    </div>
  )
}
