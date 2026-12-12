import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import type { BrowserPasswordAgentAccess } from '../../../../../../shared/browser/passwords/browser-password-agent-access'

type Mode = BrowserPasswordAgentAccess['mode']

function isMode(value: string): value is Mode {
  return value === 'ask' || value === 'never' || value === 'allow'
}

function allowedIds(access: BrowserPasswordAgentAccess): string[] {
  return access.mode === 'allow' ? access.callers.map((caller) => caller.botId) : []
}

function allowing(botIds: string[]): BrowserPasswordAgentAccess {
  return { mode: 'allow', callers: botIds.map((botId) => ({ kind: 'bot', botId })) }
}

/** An allow list with no bot left on it asks every time, so it is saved as that. */
export function savedBrowserPasswordAgentAccess(
  access: BrowserPasswordAgentAccess
): BrowserPasswordAgentAccess {
  return access.mode === 'allow' && access.callers.length === 0 ? { mode: 'ask' } : access
}

/**
 * Who may use this login when an agent signs a tab in. Only bots can be allowed: Orca checks which
 * bot asks by the token it gave that bot's run. Bots are listed by id, so a renamed bot stays
 * allowed; a deleted one shows as such until it is unticked, and can no longer sign in. With bots
 * turned off Orca reads no bots, so an allowed one shows by its id, not as deleted.
 */
export function BrowserPasswordAgentAccessField({
  value,
  onChange
}: {
  value: BrowserPasswordAgentAccess
  onChange: (next: BrowserPasswordAgentAccess) => void
}): React.JSX.Element {
  const t = useTranslate()
  const botsEnabled = useBotsEnabled()
  const bots = useBots(botsEnabled)
  const allowed = allowedIds(value)
  const gone = botsEnabled ? allowed.filter((id) => !bots.some((bot) => bot.id === id)) : []
  const unread = botsEnabled ? [] : allowed
  const toggle = (botId: string, on: boolean): void =>
    onChange(allowing(on ? [...allowed, botId] : allowed.filter((id) => id !== botId)))

  return (
    <div className="space-y-2">
      <Label>{t('settings.browser.passwords.agent.title', 'Agent access')}</Label>
      <RadioGroup
        value={value.mode}
        onValueChange={(mode) => {
          if (isMode(mode)) {
            onChange(mode === 'allow' ? allowing(allowed) : { mode })
          }
        }}
      >
        <div className="flex items-center gap-2">
          <RadioGroupItem id="browser-password-agent-ask" value="ask" />
          <Label htmlFor="browser-password-agent-ask" variant="control">
            {t('settings.browser.passwords.agent.ask', 'Ask every time')}
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <RadioGroupItem id="browser-password-agent-never" value="never" />
          <Label htmlFor="browser-password-agent-never" variant="control">
            {t('settings.browser.passwords.agent.never', 'Never')}
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <RadioGroupItem id="browser-password-agent-allow" value="allow" />
          <Label htmlFor="browser-password-agent-allow" variant="control">
            {t('settings.browser.passwords.agent.allow', 'Allow these bots without asking')}
          </Label>
        </div>
      </RadioGroup>
      {value.mode === 'allow' ? (
        <div className="ml-6 space-y-1.5">
          {!botsEnabled ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.browser.passwords.agent.botsOff',
                'Bots are turned off, so Orca cannot list them here.'
              )}
            </p>
          ) : bots.length === 0 && gone.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t('settings.browser.passwords.agent.noBots', 'You have no bots yet.')}
            </p>
          ) : null}
          {bots.map((bot) => (
            <label key={bot.id} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={allowed.includes(bot.id)}
                onCheckedChange={(checked) => toggle(bot.id, checked === true)}
              />
              {bot.name}
            </label>
          ))}
          {gone.map((botId) => (
            <label key={botId} className="flex items-center gap-2 text-sm text-muted-foreground">
              <Checkbox checked onCheckedChange={() => toggle(botId, false)} />
              {t('settings.browser.passwords.agent.deletedBot', 'Deleted bot')}
            </label>
          ))}
          {unread.map((botId) => (
            <label key={botId} className="flex items-center gap-2 text-sm text-muted-foreground">
              <Checkbox checked onCheckedChange={() => toggle(botId, false)} />
              {t('settings.browser.passwords.agent.botById', 'Bot {{id}}', { id: botId })}
            </label>
          ))}
        </div>
      ) : null}
      {value.mode === 'never' ? null : (
        <p className="text-2xs text-muted-foreground">
          {t(
            'settings.browser.passwords.agent.hint',
            'Only bots can be allowed, because Orca can check which bot is asking. Other agents are always asked.'
          )}
        </p>
      )}
    </div>
  )
}
