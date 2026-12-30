// Before a move: pick the computer, see what goes along and what stands in the way, then move.
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeftRight,
  CalendarClock,
  Laptop,
  LoaderCircle,
  Package,
  PowerOff,
  Server,
  TriangleAlert
} from 'lucide-react'
import { toast } from 'sonner'
import { HostCombobox } from '@/components/host-picker/HostCombobox'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc, ownBotHost } from '@/lib/bot-hosts'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import type { Bot } from '#shared/bot-types'
import type { BotMoveCheck, BotMoveProgress } from '#shared/bots/moving/bot-move'
import { getLocalExecutionHostLabel } from '#shared/execution-host/execution-host'
import { isListedRemoteServer } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { botErrorMessage } from '../../core/bot-presentation'
import { useBotComputerName } from '../bot-computer-name'
import { SettingsInsetGroup, SettingsInsetRow } from '../BotSettingsRows'
import { useBotMoveComputerName } from './bot-move-computer-name'
import {
  botMoveContentsText,
  botMoveLeftoverText,
  botMoveProblemText,
  botMoveSchedulesText
} from './bot-move-copy'
import { startBotMove } from './bot-move-watch'

/** Select values can't be null; a server's id is never this. */
const THIS_COMPUTER = 'this-computer'

function useMoveTargets(from: string | null): { id: string; label: string }[] {
  const t = useTranslate()
  const servers = useAppStoreKey('runtimeEnvironments')
  return [
    ...(from === null
      ? []
      : [
          {
            id: THIS_COMPUTER,
            label: translateLocalExecutionHostLabel(getLocalExecutionHostLabel(), t)
          }
        ]),
    ...servers
      .filter((server) => isListedRemoteServer(server) && server.id !== from)
      .map(({ id, name }) => ({ id, label: name }))
  ]
}

type Checked = { target: string; result: BotMoveCheck }

/** The check of the picked computer; null while it runs. */
function useBotMoveCheck(bot: Bot, from: string | null, target: string | null) {
  const [checked, setChecked] = useState<Checked | null>(null)
  const latest = useRef(0)
  const check = useCallback(async () => {
    const run = ++latest.current
    setChecked(null)
    if (target === null) {
      return
    }
    const to = target === THIS_COMPUTER ? null : target
    try {
      const result = await callBotRpc(ownBotHost(), 'bots.move.check', { botId: bot.id, from, to })
      if (run === latest.current) {
        setChecked({ target, result })
      }
    } catch (error) {
      if (run === latest.current) {
        toast.error(botErrorMessage(error))
        const problems = [{ code: 'unreachable' as const, side: 'to' as const }]
        setChecked({ target, result: { problems, contents: null, leftovers: [] } })
      }
    }
  }, [bot.id, from, target])
  useEffect(() => {
    void check()
    return () => {
      latest.current += 1
    }
  }, [check])
  return { check, result: checked?.target === target ? checked.result : null }
}

export function BotMovePicker({
  bot,
  from,
  back,
  onClose
}: {
  bot: Bot
  from: string | null
  /** The move the bot returns from: its old computer is the only one to pick. */
  back?: BotMoveProgress
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const nameOf = useBotMoveComputerName()
  const others = useMoveTargets(from)
  const targets = back
    ? [{ id: back.from ?? THIS_COMPUTER, label: nameOf(back.from, back.fromName) }]
    : others
  const [picked, setPicked] = useState<string | null>(null)
  const target =
    targets.find(({ id }) => id === picked) ?? (targets.length === 1 ? targets[0] : undefined)
  const [schedulesOn, setSchedulesOn] = useState(true)
  const [starting, setStarting] = useState(false)
  const { check, result } = useBotMoveCheck(bot, from, target?.id ?? null)
  const fromName = useBotComputerName(bot)
  const title = back
    ? t('bots.move.backTitle', 'Move back to {{computer}}', {
        computer: nameOf(back.from, back.fromName)
      })
    : t('bots.move.title', 'Move to another computer')
  const pick = t('bots.move.pick', 'Pick a computer')
  const schedulesLabel = t('bots.move.schedulesOn', 'Turn schedules on after the move')

  if (targets.length === 0) {
    return (
      <SettingsInsetGroup title={title}>
        <SettingsInsetRow
          icon={<ArrowLeftRight />}
          title={t('bots.move.none', 'No paired computer')}
          detail={t('bots.move.noneDetail', 'Pair another Orca first')}
          end={
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                appStoreActions.openSettingsTarget({ pane: 'servers', repoId: null })
                appStoreActions.openSettingsPage()
              }}
            >
              {t('bots.move.pair', 'Pair…')}
            </Button>
          }
        />
      </SettingsInsetGroup>
    )
  }

  const blocked = result !== null && result.problems.length > 0
  const start = async () => {
    if (!target) {
      return
    }
    setStarting(true)
    try {
      const to = target.id === THIS_COMPUTER ? null : target.id
      await startBotMove({ botId: bot.id, from, to, schedulesOn })
      onClose()
    } catch (error) {
      toast.error(botErrorMessage(error))
      setStarting(false)
      void check()
    }
  }
  return (
    <div className="flex flex-col gap-2.5">
      <SettingsInsetGroup title={title}>
        {back ? null : (
          <SettingsInsetRow
            icon={<ArrowLeftRight />}
            title={t('bots.move.to', 'Move to')}
            wrapEnd="button"
            end={
              <HostCombobox
                size="xs"
                className="w-auto max-w-44"
                value={target?.id ?? ''}
                onChange={setPicked}
                options={targets}
                placeholder={pick}
                searchFrom={8}
                ariaLabel={pick}
                disabled={starting}
              />
            }
          />
        )}
        {target && result === null ? (
          <SettingsInsetRow
            icon={<LoaderCircle className="animate-spin motion-reduce:animate-none" />}
            title={t('bots.settingsView.accountChecking', 'Checking…')}
            muted
          />
        ) : null}
        {result?.problems.map((problem) => {
          const computer = problem.side === 'to' && target ? target.label : fromName
          const text = botMoveProblemText(problem, { agent: bot.agent, computer })
          return (
            <SettingsInsetRow
              key={`${problem.side}:${problem.code}`}
              icon={<TriangleAlert className="text-status-warning-text" />}
              title={text.title}
              detail={text.detail}
              wrapDetail
            />
          )
        })}
        {result?.contents && !blocked ? (
          <SettingsInsetRow
            icon={<Package />}
            title={
              back
                ? t('bots.move.backContents', 'The latest moves back with it')
                : t('bots.move.contents', 'Moves with it')
            }
            detail={botMoveContentsText(result.contents)}
            wrapDetail
          />
        ) : null}
        {back && result?.contents && !blocked ? (
          <>
            <SettingsInsetRow
              icon={back.from === null ? <Laptop /> : <Server />}
              title={
                back.from === null
                  ? t('bots.move.backReplaces', 'Replaces the old content kept here')
                  : t('bots.move.backReplacesOn', 'Replaces the old content on {{computer}}', {
                      computer: nameOf(back.from, back.fromName)
                    })
              }
            />
            <SettingsInsetRow
              icon={<PowerOff />}
              title={t('bots.move.backStops', 'The one on {{computer}} turns off', {
                computer: fromName
              })}
            />
          </>
        ) : null}
        {result?.contents?.automations && !blocked ? (
          <SettingsInsetRow
            icon={<CalendarClock />}
            title={schedulesLabel}
            detail={botMoveSchedulesText(result.contents.automations)}
            end={
              <Switch
                size="compact"
                className="after:absolute after:-inset-2"
                checked={schedulesOn}
                aria-label={schedulesLabel}
                onCheckedChange={setSchedulesOn}
              />
            }
          />
        ) : null}
        {result?.leftovers.length && !blocked ? (
          <SettingsInsetRow
            icon={<TriangleAlert />}
            title={t('bots.move.after', 'To do after the move')}
            detail={result.leftovers.map((left) => botMoveLeftoverText(left).title).join(' · ')}
            wrapDetail
          />
        ) : null}
      </SettingsInsetGroup>
      <div className="flex justify-end gap-1.5">
        <Button size="xs" variant="ghost" onClick={onClose} disabled={starting}>
          {t('bots.move.cancel', 'Cancel')}
        </Button>
        {blocked ? (
          <Button size="xs" variant="outline" onClick={() => void check()}>
            {t('bots.move.again', 'Check again')}
          </Button>
        ) : (
          <Button size="xs" disabled={!result || starting} onClick={() => void start()}>
            {back ? t('bots.move.back', 'Move back') : t('bots.move.go', 'Move')}
          </Button>
        )}
      </div>
    </div>
  )
}
