// How bots work, as switches: the default for a whole computer, and one bot's own answers.
import { useContext, useEffect, useRef } from 'react'
import { MessageCircleQuestion, Network } from 'lucide-react'
import { PermissionDefaultBadge } from '@/components/agent/launch-settings/AgentPermissionChoiceItems'
import { botDefaultPermissionBadgeLabel } from '@/components/bots/settings-view/bot-default-permission-copy'
import {
  SettingsControlsOffContext,
  SettingsInsetRow
} from '@/components/bots/settings-view/BotSettingsRows'
import { Switch } from '@/components/ui/switch'
import { type Translate, useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useBotWorkSaves, useHostBots } from '@/lib/bot-catalog'
import { botWorkSaveKey } from '@/lib/bot-catalog-snapshot'
import { useBotHostLinkRead } from '@/lib/bot-host-link-read'
import { useLitBotWorkPlace } from '@/lib/bots/settings/bot-settings-place'
import { isolateBidi } from '@/store/slices/worktrees/teardown/preserved-branch-force-delete-failure'
import type { Bot } from '#shared/bot-types'
import {
  BOT_WORK_CHOICE_NAMES,
  botWorkChoices,
  type BotWorkChoiceDefaults,
  type BotWorkChoices,
  type BotWorkChoicesEdit
} from '#shared/bots/settings/bot-work-choices'
import { BOT_WORK_SWITCHES, listedBotWorkChoices } from '#shared/bots/settings/bot-work-switches'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { botWorkChoicesRowId } from '@/lib/bots/settings/bot-work-choices-row-id'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'

const ICONS = { codeWork: Network, questions: MessageCircleQuestion }

export function botWorkChoiceCopy(
  key: keyof BotWorkChoices,
  t: Translate
): { title: string; description: string } {
  return key === 'codeWork'
    ? {
        title: t('settings.bots.useWorkers', BOT_WORK_CHOICE_NAMES.codeWork),
        description: t(
          'settings.bots.useWorkersDescription',
          'Bots hand code work to other agents, so several tasks can run at once. When off, they do it themselves.'
        )
      }
    : {
        title: t('settings.bots.trackTasks', BOT_WORK_CHOICE_NAMES.questions),
        description: t(
          'settings.bots.trackTasksDescription',
          'Bots list them under Needs you and In progress. When off, they are only in the chat.'
        )
      }
}

/** The bots a default doesn't reach. `count` is the listed parts: Russian would read 21 bots as one. */
function OwnSettingLine(at: { hostId: ExecutionHostId; choice: keyof BotWorkChoices }) {
  const t = useTranslate()
  const list = new Intl.ListFormat(useIntlLocale())
  const bots = useHostBots(at.hostId, useBotHostLinkRead(at.hostId))
  const names = bots.flatMap((bot) => (bot[at.choice] === undefined ? [] : isolateBidi(bot.name)))
  if (names.length > 3) {
    const more = t('settings.bots.moreBots', '{{count}} more', { count: names.length - 2 })
    names.splice(2, Infinity, more)
  }
  return names.length === 0 ? null : (
    <span className="mt-1 block wrap-anywhere">
      {t('settings.bots.keepOwnSetting', '{{names}} keep their own setting.', {
        names: list.format(names),
        count: names.length,
        defaultValue_one: '{{names}} keeps its own setting.'
      })}
    </span>
  )
}

/** The default for every bot on one computer. */
export function BotWorkChoiceDefaultRows({
  hostId,
  settings,
  onChange
}: {
  hostId: ExecutionHostId
  /** Null until that computer answers. */
  settings: BotWorkChoiceDefaults | null
  onChange: (updates: BotWorkChoiceDefaults) => void
}): React.JSX.Element {
  const t = useTranslate()
  const choices = botWorkChoices(null, settings)
  return (
    <div id={botWorkChoicesRowId(hostId)} data-settings-target-rows="">
      {BOT_WORK_SWITCHES.map(({ key, isOn, editDefault }) => {
        const { title, description } = botWorkChoiceCopy(key, t)
        return (
          <SettingsSwitchRow
            key={key}
            id={botWorkChoicesRowId(hostId, key)}
            label={title}
            description={
              <>
                {description}
                <OwnSettingLine hostId={hostId} choice={key} />
              </>
            }
            checked={settings !== null && isOn(choices)}
            disabled={settings === null}
            onChange={() => onChange(editDefault(!isOn(choices)))}
          />
        )
      })}
    </div>
  )
}

/** One bot's own answers; none on a host whose Orca doesn't keep them. */
export function BotWorkChoiceRows({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotWorkChoicesEdit) => Promise<Bot | null>
}): React.JSX.Element | null {
  const t = useTranslate()
  const controlsOff = useContext(SettingsControlsOffContext)
  const lit = useLitBotWorkPlace(bot)
  const litRow = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (lit) {
      litRow.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [lit])
  // One save at a time per choice: a second would take the first's unsaved answer for the saved one.
  const saves = useBotWorkSaves()
  const choices = listedBotWorkChoices(bot)
  if (!choices) {
    return null
  }
  return (
    <>
      {BOT_WORK_SWITCHES.map(({ key, isOn, edit }) => {
        const Icon = ICONS[key]
        const { title } = botWorkChoiceCopy(key, t)
        const own = bot[key] !== undefined
        const busy = saves.has(botWorkSaveKey(bot, key))
        return (
          <SettingsInsetRow
            key={key}
            ref={lit?.lit === key ? litRow : undefined}
            className={lit?.lit === key ? 'settings-target-highlight' : undefined}
            icon={<Icon />}
            title={title}
            wrapDetail
            detail={
              own ? (
                <span className="flex flex-wrap items-baseline gap-x-1.5">
                  <span>
                    {t('settings.bots.onlyForBot', 'Only for {{name}}', { name: bot.name })}
                  </span>
                  <span aria-hidden>·</span>
                  <button
                    type="button"
                    disabled={controlsOff || busy}
                    aria-label={`${title}: ${t('settings.bots.permissionReset', 'Reset to default')}`}
                    onClick={(event) => {
                      // The button goes away with the answer it resets.
                      event.currentTarget
                        .closest('[data-inset-row]')
                        ?.querySelector<HTMLElement>('[role="switch"]')
                        ?.focus()
                      void update(edit(null))
                    }}
                    className="whitespace-nowrap text-foreground underline decoration-ring underline-offset-2 hover:decoration-foreground disabled:pointer-events-none"
                  >
                    {t('settings.bots.permissionReset', 'Reset to default')}
                  </button>
                </span>
              ) : undefined
            }
            value={
              own ? undefined : <PermissionDefaultBadge label={botDefaultPermissionBadgeLabel(t)} />
            }
            end={
              <Switch
                size="compact"
                className="after:absolute after:-inset-2"
                checked={isOn(choices)}
                aria-label={title}
                pending={busy ? 'saving' : undefined}
                // Not `disabled`, which would drop the focus.
                aria-disabled={busy}
                onCheckedChange={() => {
                  if (!busy) {
                    void update(edit(!isOn(choices)))
                  }
                }}
              />
            }
          />
        )
      })}
    </>
  )
}
