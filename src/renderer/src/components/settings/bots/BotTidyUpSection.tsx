import { botCodedText } from '../../../../../shared/bots/bot-failure-copy'
import { useState } from 'react'
import { create } from 'zustand'
import { launchModelLabel } from '@/components/agent/agent-launch-model-label'
import { BotAgentLaunchPicker } from '@/components/bots/BotAgentLaunchPicker'
import { BotTidyUpReview, tidyUpRunMeta } from '@/components/bots/BotTidyUpReview'
import { botAgentLabel } from '@/components/bots/bot-presentation'
import { useBotAgentMenu } from '@/components/bots/use-bot-agent-choices'
import { useBotTidyUp } from '@/components/bots/use-bot-tidy-up'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
import { botRefKey } from '@/lib/bot-hosts'
import type { BotAgentSetup } from '../../../../../shared/bots/bot-agent-setup'
import { BOTS_TIDY_UP_AGENT_SETUP_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { tidyUpSupported, type Bot } from '../../../../../shared/bot-types'
import {
  botTidyUp,
  TIDY_UP_EVERY_CHOICES,
  tidyUpChangeCount,
  type BotTidyUpPatch,
  type TidyUpEvery
} from '../../../../../shared/bots/bot-tidy-up'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { Switch } from '@/components/ui/switch'
import { tidyUpLine } from '@/components/bots/bot-settings-row-states'
import { SettingsRow, SettingsSubsectionHeader } from '../form-controls/SettingsFormControls'

const usePendingSetupSaves = create<ReadonlyMap<string, number>>(() => new Map())

function changePendingSetupSaves(botKey: string, delta: 1 | -1): void {
  usePendingSetupSaves.setState((pending) => {
    const next = new Map(pending)
    const count = (next.get(botKey) ?? 0) + delta
    if (count > 0) {
      next.set(botKey, count)
    } else {
      next.delete(botKey)
    }
    return next
  }, true)
}

function isEvery(value: string): value is TidyUpEvery {
  return TIDY_UP_EVERY_CHOICES.some((choice) => choice === value)
}

const everyLabel = (every: TidyUpEvery): string =>
  every === 'night'
    ? translate('settings.bots.tidyUp.everyNight', 'Each night after 3 AM')
    : translate('settings.bots.tidyUp.everyWeek', 'Once a week, after 3 AM')

/** Settings › Bots › Memory upkeep: the nightly Tidy-up, its last run, and Tidy now. */
export function BotTidyUpSection({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element | null {
  const t = useTranslate()
  const setting = botTidyUp(bot)
  const setup = setting.agentSetup ?? { agent: bot.agent, launch: bot.launch }
  const canSetAgent = useBotHostHas(bot.hostId, BOTS_TIDY_UP_AGENT_SETUP_RUNTIME_CAPABILITY)
  const menu = useBotAgentMenu(bot.hostId, setting.on && canSetAgent, setup.agent)
  const { view, tidyNow, undo } = useBotTidyUp(bot)
  const [reviewing, setReviewing] = useState(false)
  const botKey = botRefKey(bot)
  const savingSetup = usePendingSetupSaves((pending) => pending.has(botKey))
  // Only the changed field, so quick edits never undo each other.
  const change = (next: BotTidyUpPatch): void => {
    void update({ tidyUp: next })
  }
  const saveSetup = (agentSetup: BotAgentSetup | null): void => {
    changePendingSetupSaves(botKey, 1)
    void update({ tidyUp: { agentSetup } }).finally(() => changePendingSetupSaves(botKey, -1))
  }
  if (!tidyUpSupported(bot.agent)) {
    return null
  }
  const last = view?.last ?? null
  return (
    <section className="space-y-4">
      <SettingsSubsectionHeader
        title={t('settings.bots.tidyUp.title', 'Memory upkeep')}
        description={tidyUpLine(setting, last?.at)}
        action={
          <Switch
            checked={setting.on}
            onCheckedChange={() => change({ on: !setting.on })}
            aria-label={t('settings.bots.tidyUp.title', 'Memory upkeep')}
          />
        }
      />
      {view?.turnedOff || !setting.on ? (
        <p className="text-xs text-muted-foreground">
          {view?.turnedOff
            ? t(
                'settings.bots.tidyUp.turnedOff',
                'Turned off after 10 tidy-ups in a row failed. Last: {{error}}',
                { error: botCodedText(view.turnedOff, view.turnedOffFailure, t) }
              )
            : t(
                'settings.bots.tidyUp.onDescription',
                'Merges repeats, marks facts that changed, files details into topic files and moves old lines to memory/archive.md. Changes memory files only; it can’t post or touch projects.'
              )}
        </p>
      ) : null}
      {setting.on ? (
        <>
          <SettingsRow
            label={t('settings.bots.tidyUp.every', 'How often')}
            description={t(
              'settings.bots.tidyUp.everyDescriptionAwake',
              'If this computer is asleep then, it runs once it is awake. Only after nights with new chats. Each tidy-up uses your {{agent}} plan, like a short chat.',
              { agent: botAgentLabel(setup.agent) }
            )}
            control={
              <Select
                value={setting.every}
                onValueChange={(value) => {
                  if (isEvery(value)) {
                    change({ every: value })
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-64 max-w-full"
                  aria-label={t('settings.bots.tidyUp.every', 'How often')}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TIDY_UP_EVERY_CHOICES.map((choice) => (
                    <SelectItem key={choice} value={choice}>
                      {everyLabel(choice)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
          {canSetAgent ? (
            <SettingsRow
              label={t('settings.bots.tidyUp.agentAndModel', 'Agent and model')}
              control={
                <div className="w-64 max-w-full">
                  <BotAgentLaunchPicker
                    model={menu.model}
                    choices={menu.choices}
                    value={setup}
                    worktreeId={folderWorkspaceKey(bot.folderWorkspaceId)}
                    withPermission={false}
                    disabled={savingSetup}
                    background={{
                      resetLabel: t('settings.bots.tidyUp.useAgentDefaults', 'Use agent defaults')
                    }}
                    inherit={{
                      label: t('settings.bots.tidyUp.useBotSettings', 'Use bot settings'),
                      detail: [
                        botAgentLabel(bot.agent),
                        launchModelLabel(bot.agent, bot.launch?.model)
                      ]
                        .filter(Boolean)
                        .join(' · '),
                      agent: bot.agent,
                      chosen: setting.agentSetup === undefined,
                      onChoose: () => setting.agentSetup && saveSetup(null)
                    }}
                    onChange={({ agent, launch }) => saveSetup({ agent, launch })}
                  />
                </div>
              }
            />
          ) : null}
          <SettingsRow
            label={t('settings.bots.tidyUp.lastTidied', 'Last tidied')}
            description={
              <>
                {last ? (
                  <>
                    {tidyUpRunMeta(last, false)}
                    {' · '}
                    {t('settings.bots.tidyUp.changes', '{{count}} changes', {
                      count: tidyUpChangeCount(last),
                      defaultValue_one: '{{count}} change'
                    })}
                    {' · '}
                    <button
                      type="button"
                      className="underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => setReviewing(true)}
                    >
                      {t('settings.bots.tidyUp.review', 'Review')}
                    </button>
                  </>
                ) : (
                  t(
                    'settings.bots.tidyUp.never',
                    'Not yet. The first comes after a night with new chats.'
                  )
                )}
                {view?.error && !view.turnedOff ? (
                  <>
                    <br />
                    {botCodedText(view.error, view.failure, t)}
                  </>
                ) : null}
                <br />
                {t('settings.bots.tidyUp.whileRunning', 'Orca must be running on this computer.')}
              </>
            }
            control={
              <Button
                variant="outline"
                size="sm"
                disabled={savingSetup || view?.running === true || bot.paused}
                onClick={() => void tidyNow()}
              >
                {view?.running
                  ? t('settings.bots.tidyUp.tidying', 'Tidying…')
                  : t('settings.bots.tidyUp.now', 'Tidy now')}
              </Button>
            }
          />
        </>
      ) : null}
      {last ? (
        <BotTidyUpReview
          run={last}
          open={reviewing}
          onOpenChange={setReviewing}
          onUndo={() => last.rowId && void undo(last.rowId)}
        />
      ) : null}
    </section>
  )
}
