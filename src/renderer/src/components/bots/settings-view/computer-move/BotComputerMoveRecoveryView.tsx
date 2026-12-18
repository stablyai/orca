// Recovery, pause-fenced, and retired source deletion cards for Bot Settings › Computer.
import { AlertTriangle, CheckCircle2, Loader2, RotateCcw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { BotMoveHostJournalView } from '../../../../../../shared/rpc-contract/bots-move-params'
import { SettingsInsetGroup } from '../BotSettingsRows'
import type { UncertainMoveState } from './useBotComputerMove'

export function BotMovedRetiredCard({
  bot,
  busyPhase,
  showDeleteConfirm,
  setShowDeleteConfirm,
  deleteConfirmName,
  setDeleteConfirmName,
  onDeleteRetiredOriginal
}: {
  bot: Bot
  busyPhase: string | null
  showDeleteConfirm: boolean
  setShowDeleteConfirm: (open: boolean) => void
  deleteConfirmName: string
  setDeleteConfirmName: (name: string) => void
  onDeleteRetiredOriginal: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const computer = bot.move?.peerComputerName ?? ''
  return (
    <SettingsInsetGroup
      title={t('bots.move.sectionTitle', 'Move to another computer')}
      foot={t(
        'bots.move.retiredFoot',
        'This original copy is paused and kept read-only so both computers never run together.'
      )}
    >
      <div className="flex flex-col gap-3 p-3">
        <div className="flex items-start gap-2.5 text-xs">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-status-success" />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium text-foreground">
              {t('bots.move.movedToTitle', 'Moved to {{computer}}', { computer })}
            </p>
            <p className="mt-0.5 text-muted-foreground">
              {t(
                'bots.move.movedToDetail',
                'Your new copy is on {{computer}}. Verify it works there before permanently removing this retired copy.',
                { computer }
              )}
            </p>
          </div>
        </div>

        {!showDeleteConfirm ? (
          <div>
            <Button
              type="button"
              variant="ghost-destructive"
              size="sm"
              onClick={() => setShowDeleteConfirm(true)}
            >
              <Trash2 className="size-3.5" />
              {t('bots.move.deleteRetiredAction', 'Delete retired original…')}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-2.5">
            <p className="text-xs text-foreground">
              {t(
                'bots.move.deleteRetiredPrompt',
                'Type "{{name}}" to delete this retired bot record and its local copy here.',
                { name: bot.name }
              )}
            </p>
            <div className="flex items-center gap-2">
              <Input
                value={deleteConfirmName}
                onChange={(e) => setDeleteConfirmName(e.target.value)}
                placeholder={bot.name}
                className="h-8"
              />
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={busyPhase !== null || deleteConfirmName.trim() !== bot.name}
                onClick={onDeleteRetiredOriginal}
              >
                {t('bots.move.deleteConfirmBtn', 'Delete')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setShowDeleteConfirm(false)
                  setDeleteConfirmName('')
                }}
              >
                {t('common.cancel', 'Cancel')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </SettingsInsetGroup>
  )
}

export function BotUncertainMoveCard({
  bot,
  uncertainMove,
  matchingDestHostId,
  canAbortSourceWithoutDest,
  busyPhase,
  onFinishRecovery,
  onAbortOrRestore
}: {
  bot: Bot
  uncertainMove: UncertainMoveState | null
  matchingDestHostId: ExecutionHostId | null
  canAbortSourceWithoutDest: boolean
  busyPhase: string | null
  onFinishRecovery: (moveId: string, destHostId: ExecutionHostId) => void
  onAbortOrRestore: (moveId: string, destHostId: ExecutionHostId | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const recoveryMoveId = uncertainMove?.moveId ?? bot.move?.moveId ?? ''
  const recoveryDestHostId = uncertainMove?.destHostId ?? matchingDestHostId
  const restoreBlockedOffline = recoveryDestHostId === null && !canAbortSourceWithoutDest
  return (
    <SettingsInsetGroup title={t('bots.move.recoveryTitle', 'Unfinished move')}>
      <div className="flex flex-col gap-3 p-3">
        <div className="flex items-start gap-2 text-xs">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-status-warning" />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium text-foreground">
              {t('bots.move.recoveryHeadline', 'Both copies stay paused until this move finishes')}
            </p>
            <p className="mt-0.5 text-muted-foreground">
              {uncertainMove?.message ??
                t('bots.move.confirmingDetail', 'Waiting to finish handoff with {{computer}}.', {
                  computer: bot.move?.peerComputerName ?? ''
                })}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {recoveryDestHostId ? (
            <Button
              type="button"
              size="sm"
              disabled={busyPhase !== null}
              onClick={() => onFinishRecovery(recoveryMoveId, recoveryDestHostId)}
            >
              {busyPhase === 'finishing' ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('bots.move.finishMove', 'Finish move')}
            </Button>
          ) : null}
          {!uncertainMove?.afterFinalize && bot.move?.phase !== 'moved' ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busyPhase !== null || restoreBlockedOffline}
              onClick={() => onAbortOrRestore(recoveryMoveId, recoveryDestHostId)}
            >
              <RotateCcw className="size-3.5" />
              {t('bots.move.restoreOriginal', 'Restore original')}
            </Button>
          ) : null}
        </div>
        {restoreBlockedOffline ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'bots.move.destHostOfflineForRestore',
              'Destination computer is offline; reconnect it to verify or roll back any copied bot before restoring.'
            )}
          </p>
        ) : null}
      </div>
    </SettingsInsetGroup>
  )
}

export function BotPausedMovingCard({
  bot,
  matchingDest,
  canAbortSourceWithoutDest,
  busyPhase,
  onFinishRecovery,
  onAbortOrRestore
}: {
  bot: Bot
  matchingDest: {
    hostId: ExecutionHostId
    destEntry: BotMoveHostJournalView | null
  } | null
  canAbortSourceWithoutDest: boolean
  busyPhase: string | null
  onFinishRecovery: (moveId: string, destHostId: ExecutionHostId) => void
  onAbortOrRestore: (moveId: string, destHostId: ExecutionHostId | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const move = bot.move!
  const canFinish =
    matchingDest?.destEntry?.phase === 'confirming' ||
    matchingDest?.destEntry?.phase === 'completed'
  const destHostId = matchingDest?.hostId ?? null
  const restoreBlockedOffline = destHostId === null && !canAbortSourceWithoutDest
  return (
    <SettingsInsetGroup title={t('bots.move.inProgressTitle', 'Move in progress')}>
      <div className="flex flex-col gap-3 p-3">
        <div className="flex items-start gap-2 text-xs">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-status-warning" />
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-medium text-foreground">
              {t('bots.move.pausedForMoveTo', 'Paused while moving to {{computer}}', {
                computer: move.peerComputerName
              })}
            </p>
            <p className="mt-0.5 text-muted-foreground">
              {canFinish
                ? t(
                    'bots.move.destCommittedHint',
                    'The destination copy already landed; finish activation or restore this original.'
                  )
                : t(
                    'bots.move.pausedSourceHint',
                    'Restore the original to resume editing and running automations here.'
                  )}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canFinish && destHostId ? (
            <Button
              type="button"
              size="sm"
              disabled={busyPhase !== null}
              onClick={() => onFinishRecovery(move.moveId, destHostId)}
            >
              {t('bots.move.finishMove', 'Finish move')}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busyPhase !== null || restoreBlockedOffline}
            onClick={() => onAbortOrRestore(move.moveId, destHostId)}
          >
            <RotateCcw className="size-3.5" />
            {t('bots.move.restoreOriginal', 'Restore original')}
          </Button>
        </div>
        {restoreBlockedOffline ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'bots.move.destHostOfflineForRestore',
              'Destination computer is offline; reconnect it to verify or roll back any copied bot before restoring.'
            )}
          </p>
        ) : null}
      </div>
    </SettingsInsetGroup>
  )
}
