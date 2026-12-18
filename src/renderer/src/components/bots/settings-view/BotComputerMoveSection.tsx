// Owner-only cross-computer bot migration UI inside Bot Settings › Computer.
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '../../../../../shared/bot-types'
import { SettingsInsetGroup } from './BotSettingsRows'
import {
  BotMovedRetiredCard,
  BotPausedMovingCard,
  BotUncertainMoveCard
} from './computer-move/BotComputerMoveRecoveryView'
import {
  BotComputerMovePrepareForm,
  BotComputerMoveStagedForm
} from './computer-move/BotComputerMoveStagingCard'
import { MoveSetupChecklistCard } from './computer-move/MoveSetupChecklistCard'
import { useBotComputerMove } from './computer-move/useBotComputerMove'

function BotComputerMoveInner({
  bot,
  onDeleted
}: {
  bot: Bot
  onDeleted?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const state = useBotComputerMove(bot, onDeleted)
  const move = bot.move

  const destActivationPending =
    move?.phase === 'moved' &&
    Boolean(
      state.uncertainMove ||
      (state.matchingDestForActiveSource?.destEntry &&
        state.matchingDestForActiveSource.destEntry.phase !== 'completed')
    )

  if (move?.phase === 'moved' && !destActivationPending) {
    return (
      <BotMovedRetiredCard
        bot={bot}
        busyPhase={state.busyPhase}
        showDeleteConfirm={state.showDeleteConfirm}
        setShowDeleteConfirm={state.setShowDeleteConfirm}
        deleteConfirmName={state.deleteConfirmName}
        setDeleteConfirmName={state.setDeleteConfirmName}
        onDeleteRetiredOriginal={() => void state.handleDeleteRetiredOriginal()}
      />
    )
  }

  if (
    move?.phase === 'confirming' ||
    move?.phase === 'uncertain' ||
    destActivationPending ||
    state.uncertainMove
  ) {
    return (
      <BotUncertainMoveCard
        bot={bot}
        uncertainMove={state.uncertainMove}
        matchingDestHostId={state.recoveryDestHostId}
        canAbortSourceWithoutDest={state.canAbortSourceWithoutDest}
        busyPhase={state.busyPhase}
        onFinishRecovery={(moveId, destHostId) =>
          void state.handleFinishRecovery(moveId, destHostId)
        }
        onAbortOrRestore={(moveId, destHostId) =>
          void state.handleAbortOrRestore(moveId, destHostId)
        }
      />
    )
  }

  if (move?.phase === 'paused-moving' && !state.staged) {
    return (
      <BotPausedMovingCard
        bot={bot}
        matchingDest={state.matchingDestForActiveSource}
        canAbortSourceWithoutDest={state.canAbortSourceWithoutDest}
        busyPhase={state.busyPhase}
        onFinishRecovery={(moveId, destHostId) =>
          void state.handleFinishRecovery(moveId, destHostId)
        }
        onAbortOrRestore={(moveId, destHostId) =>
          void state.handleAbortOrRestore(moveId, destHostId)
        }
      />
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {move?.phase === 'moved-here' && !move.checklistDismissedAt && move.checklist ? (
        <MoveSetupChecklistCard
          checklist={move.checklist}
          title={t('bots.move.movedHereTitle', 'Setup after moving from {{computer}}', {
            computer: move.peerComputerName
          })}
          subtitle={t(
            'bots.move.movedHereSubtitle',
            'Your files, chats, items, and disabled automations moved here. Finish these local items on this computer.'
          )}
          onDismiss={() => void state.handleDismissChecklist()}
          dismissing={state.dismissingChecklist}
        />
      ) : null}

      <SettingsInsetGroup
        title={t('bots.move.sectionTitle', 'Move to another computer')}
        action={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-6"
            aria-label={t('bots.move.refreshHosts', 'Refresh computers')}
            disabled={state.loadingHosts || state.busyPhase !== null}
            onClick={() => void state.loadHostState()}
          >
            <RefreshCw className={cn('size-3.5', state.loadingHosts && 'animate-spin')} />
          </Button>
        }
        foot={t(
          'bots.move.sectionFoot',
          'Moves soul, memory, skills, chat history (fresh CLI sessions on the new computer), items, work history, and disabled automations. Local sign-ins and secrets stay on each computer.'
        )}
      >
        {state.staged ? (
          <BotComputerMoveStagedForm
            staged={state.staged}
            destinationNameInput={state.destinationNameInput}
            setDestinationNameDraft={state.setDestinationNameDraft}
            workspaceChoices={state.workspaceChoices}
            onWorkspaceResolutionChange={(srcId, val) =>
              void state.handleWorkspaceResolutionChange(srcId, val)
            }
            busyPhase={state.busyPhase}
            stageError={state.stageError}
            progressNote={state.progressNote}
            onConfirmMove={() => void state.handleConfirmMove()}
            onAbortOrRestore={(moveId, destHostId, token) =>
              void state.handleAbortOrRestore(moveId, destHostId, token)
            }
          />
        ) : (
          <BotComputerMovePrepareForm
            targets={state.targets}
            compatibleTargets={state.compatibleTargets}
            selectedTarget={state.selectedTarget}
            selectedDestHostId={state.selectedDestHostId}
            onSelectDestHostId={state.setPickedDestHostId}
            sourcePreflight={state.sourcePreflight}
            sourcePreflightError={state.sourcePreflightError}
            blockers={state.blockers}
            destinationNameInput={state.destinationNameInput}
            setDestinationNameDraft={state.setDestinationNameDraft}
            allowIdRemap={state.allowIdRemap}
            setAllowIdRemap={state.setAllowIdRemap}
            busyPhase={state.busyPhase}
            stageError={state.stageError}
            progressNote={state.progressNote}
            onStartStage={(stopActiveWork) => void state.startStage(stopActiveWork)}
          />
        )}
      </SettingsInsetGroup>
    </div>
  )
}

export function BotComputerMoveSection({
  bot,
  onDeleted
}: {
  bot: Bot
  onDeleted?: () => void
}): React.JSX.Element | null {
  const isSharedTeammateBot = useSharedBotHostOf(bot.hostId) !== null
  if (isSharedTeammateBot) {
    return null
  }
  return <BotComputerMoveInner key={bot.id} bot={bot} onDeleted={onDeleted} />
}
