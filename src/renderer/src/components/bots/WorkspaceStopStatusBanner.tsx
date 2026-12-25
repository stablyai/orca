import { useCallback, useState } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import { useTranslate } from '@/i18n/use-translate'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botErrorText } from './bot-presentation'

type Props = {
  group: BotGroup | undefined
  threadId: string | undefined
  risk: readonly string[]
  uncertain: boolean
  bots: readonly { id: string; hostId: string; name: string }[]
  onStop: () => void
}

type StatusReport = {
  pending: boolean
  unconfirmedInstances: string[]
  waitingCards: { sessionId: string; operationId: string }[]
  pendingStops?: { sessionId: string; botId: string; ticket: string }[]
  uncertainBots?: { botId: string; ticket: string }[]
  roomHolds?: { room: string; botId: string; ticket: string }[]
}

export function WorkspaceStopStatusBanner({
  group,
  threadId,
  risk,
  uncertain,
  bots,
  onStop
}: Props) {
  const t = useTranslate()
  const [stopStatusText, setStopStatusText] = useState('')
  const [checkingStopStatus, setCheckingStopStatus] = useState(false)
  const [recheckingStop, setRecheckingStop] = useState(false)

  const checkStopStatus = useCallback(() => {
    if (!group || checkingStopStatus) {
      return
    }
    setCheckingStopStatus(true)
    void callBotRpc<StatusReport>(group, 'bots.groups.workspace.status', {
      groupId: group.id,
      threadId
    })
      .then((report) => {
        const pendingCount =
          report.unconfirmedInstances.length +
          (report.pendingStops?.length ?? 0) +
          (report.roomHolds?.length ?? 0) +
          (report.uncertainBots?.length ?? 0)
        if (!report.pending && pendingCount === 0 && report.waitingCards.length === 0) {
          setStopStatusText(
            t(
              'bots.groups.workspace.stopStatusClear',
              'Read-only check: all tracked tasks confirmed stopped.'
            )
          )
        } else {
          setStopStatusText(
            t(
              'bots.groups.workspace.stopStatusPending',
              'Read-only check: {{unconfirmed}} unconfirmed instance(s), {{waiting}} queued item(s).',
              {
                unconfirmed: Math.max(pendingCount, report.pending ? 1 : 0),
                waiting: report.waitingCards.length
              }
            )
          )
        }
      })
      .catch((error: unknown) => setStopStatusText(botErrorText(error)))
      .finally(() => setCheckingStopStatus(false))
  }, [group, threadId, checkingStopStatus, t])

  const recheckAndUnlock = useCallback(() => {
    if (!group || recheckingStop) {
      return
    }
    setRecheckingStop(true)
    void callBotRpc<{ unlocked: boolean; tickets: string[] }>(
      group,
      'bots.groups.workspace.recheckStop',
      { groupId: group.id }
    )
      .then((res) => {
        setStopStatusText(
          res.unlocked
            ? t(
                'bots.groups.workspace.recheckUnlocked',
                'Recheck complete: remaining tasks verified exited and lock cleared.'
              )
            : t(
                'bots.groups.workspace.recheckFailed',
                'Recheck could not confirm all tasks stopped; lock remains active.'
              )
        )
      })
      .catch((error: unknown) => setStopStatusText(botErrorText(error)))
      .finally(() => setRecheckingStop(false))
  }, [group, recheckingStop, t])

  if (!risk.length && !uncertain) {
    return null
  }
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 px-3 text-xs">
      {risk.length
        ? t(
            'bots.groups.workspace.risk',
            'Old tasks may still write files. Dispatch paused for {{members}}.',
            {
              members: risk
                .map(
                  (id) => bots.find((b) => b.id === id && b.hostId === group?.hostId)?.name ?? id
                )
                .join(', ')
            }
          )
        : t('bots.groups.workspace.unknown', 'Activity needs verification.')}
      <button type="button" disabled={checkingStopStatus} onClick={checkStopStatus}>
        {t('bots.groups.workspace.checkStopStatus', 'Check stop status')}
      </button>
      <button type="button" disabled={recheckingStop} onClick={recheckAndUnlock}>
        {t('bots.groups.workspace.recheckStop', 'Recheck & unlock by ticket')}
      </button>
      <button type="button" onClick={onStop}>
        {threadId
          ? t('bots.groups.workspace.stopTopic', 'Stop this topic')
          : t('bots.groups.workspace.stopMain', 'Stop main chat')}
      </button>
      {stopStatusText ? <span role="status">{stopStatusText}</span> : null}
    </div>
  )
}
