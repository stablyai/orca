// Staging confirmation form and pre-stage computer selection UI for Bot Settings › Computer.
import { ArrowRight, FolderGit2, Laptop, Loader2, Server } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { BotMigrationQuiescenceBlocker } from '../../../../../../shared/bots/bot-migration'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { BotMovePreflightResult } from '../../../../../../shared/rpc-contract/bots-move-params'
import { SettingsInsetRow } from '../BotSettingsRows'
import { DETACH_WORKSPACE_VALUE, type CandidateTargetHost } from './bot-move-targets'
import { MoveSetupChecklistCard } from './MoveSetupChecklistCard'
import type { StagedMoveState } from './useBotComputerMove'

export function BotComputerMoveStagedForm({
  staged,
  destinationNameInput,
  setDestinationNameDraft,
  workspaceChoices,
  onWorkspaceResolutionChange,
  busyPhase,
  stageError,
  progressNote,
  onConfirmMove,
  onAbortOrRestore
}: {
  staged: StagedMoveState
  destinationNameInput: string
  setDestinationNameDraft: (name: string) => void
  workspaceChoices: Record<string, string>
  onWorkspaceResolutionChange: (sourceWorkspaceId: string, value: string) => void
  busyPhase: string | null
  stageError: string | null
  progressNote: string | null
  onConfirmMove: () => void
  onAbortOrRestore: (moveId: string, destHostId: ExecutionHostId, transferToken: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-[13px] font-medium text-foreground">
          {t('bots.move.stagedReady', 'Ready to move to {{computer}}', {
            computer: staged.stageResult.destinationHost.computerName
          })}
        </span>
        <span className="text-muted-foreground">
          {t('bots.move.stagedBotId', 'Name: {{name}}', {
            name: staged.stageResult.destinationName
          })}
        </span>
      </div>

      {staged.stageResult.collisions.botIdTaken ||
      staged.stageResult.collisions.collidingChatIds.length > 0 ||
      staged.stageResult.collisions.collidingAutomationIds.length > 0 ? (
        <div className="rounded-md bg-background/60 px-2.5 py-2 text-xs text-muted-foreground">
          {staged.stageResult.collisions.collidingChatIds.length > 0 ? (
            <p>
              {t(
                'bots.move.collisionChats',
                '{{count}} colliding chat ID(s) will be safely reassigned on destination.',
                { count: staged.stageResult.collisions.collidingChatIds.length }
              )}
            </p>
          ) : null}
          {staged.stageResult.collisions.collidingAutomationIds.length > 0 ? (
            <p>
              {t(
                'bots.move.collisionAutos',
                '{{count}} automation ID(s) will be reassigned (all imported disabled).',
                { count: staged.stageResult.collisions.collidingAutomationIds.length }
              )}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <label className="text-xs font-medium text-muted-foreground">
          {t('bots.move.destNameLabel', 'Destination bot name')}
        </label>
        <Input
          value={destinationNameInput}
          onChange={(e) => setDestinationNameDraft(e.target.value)}
          disabled={busyPhase !== null}
          className="h-8"
        />
      </div>

      {staged.stageResult.workspaceCandidates.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium text-muted-foreground">
            {t('bots.move.linkedWorkspaces', 'Linked workspaces')}
          </p>
          {staged.stageResult.workspaceCandidates.map((cand) => (
            <div
              key={cand.sourceWorkspaceId}
              className="flex flex-col gap-1 rounded-md bg-background/60 p-2 text-xs"
            >
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <FolderGit2 className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{cand.sourceName}</span>
                {cand.repoRemoteIdentity ? (
                  <span className="truncate text-[11px] font-normal text-muted-foreground">
                    ({cand.repoRemoteIdentity})
                  </span>
                ) : null}
              </div>
              <Select
                value={workspaceChoices[cand.sourceWorkspaceId] ?? DETACH_WORKSPACE_VALUE}
                onValueChange={(value) =>
                  onWorkspaceResolutionChange(cand.sourceWorkspaceId, value)
                }
                disabled={busyPhase !== null}
              >
                <SelectTrigger size="sm" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={DETACH_WORKSPACE_VALUE}>
                    {t('bots.move.detachWorkspace', 'Leave detached (relink later)')}
                  </SelectItem>
                  {cand.matchedTargets.map((target) => (
                    <SelectItem key={target.workspaceId} value={target.workspaceId}>
                      {target.name} ({target.kind})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ))}
        </div>
      ) : null}

      <MoveSetupChecklistCard
        checklist={staged.stageResult.checklist}
        title={t('bots.move.previewChecklist', 'After moving, set up on {{computer}}', {
          computer: staged.stageResult.destinationHost.computerName
        })}
      />

      {stageError ? (
        <div className="border-t border-border/60 px-3 py-2 text-xs text-destructive">
          {stageError}
        </div>
      ) : null}

      {progressNote ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          {progressNote}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busyPhase !== null || destinationNameInput.trim().length === 0}
          onClick={onConfirmMove}
        >
          {busyPhase === 'confirming' ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {t('bots.move.confirmMoveBtn', 'Confirm & move bot')}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busyPhase !== null}
          onClick={() => onAbortOrRestore(staged.moveId, staged.destHostId, staged.transferToken)}
        >
          {t('bots.move.cancelMoveBtn', 'Cancel & restore original')}
        </Button>
      </div>
    </div>
  )
}

export function BotComputerMovePrepareForm({
  targets,
  compatibleTargets,
  selectedTarget,
  selectedDestHostId,
  onSelectDestHostId,
  sourcePreflight,
  sourcePreflightError,
  blockers,
  destinationNameInput,
  setDestinationNameDraft,
  allowIdRemap,
  setAllowIdRemap,
  busyPhase,
  stageError,
  progressNote,
  onStartStage
}: {
  targets: readonly CandidateTargetHost[]
  compatibleTargets: readonly CandidateTargetHost[]
  selectedTarget: CandidateTargetHost | null
  selectedDestHostId: ExecutionHostId | null
  onSelectDestHostId: (hostId: ExecutionHostId) => void
  sourcePreflight: BotMovePreflightResult | null
  sourcePreflightError: string | null
  blockers: readonly BotMigrationQuiescenceBlocker[]
  destinationNameInput: string
  setDestinationNameDraft: (name: string) => void
  allowIdRemap: boolean
  setAllowIdRemap: (value: boolean) => void
  busyPhase: string | null
  stageError: string | null
  progressNote: string | null
  onStartStage: (stopActiveWork: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <SettingsInsetRow
        icon={selectedTarget?.hostId === LOCAL_EXECUTION_HOST_ID ? <Laptop /> : <Server />}
        title={t('bots.move.destinationLabel', 'Destination computer')}
        wrapEnd="select"
        end={
          targets.length > 0 ? (
            <Select
              value={selectedDestHostId ?? ''}
              onValueChange={(value) => {
                const matched = targets.find((target) => target.hostId === value)
                if (matched) {
                  onSelectDestHostId(matched.hostId)
                }
              }}
              disabled={busyPhase !== null || compatibleTargets.length === 0}
            >
              <SelectTrigger size="sm" className="min-w-44">
                <SelectValue
                  placeholder={t('bots.move.noCompatibleHost', 'No compatible computer online')}
                />
              </SelectTrigger>
              <SelectContent>
                {targets.map((target) => (
                  <SelectItem
                    key={target.hostId}
                    value={target.hostId}
                    disabled={target.blockedReason !== null}
                  >
                    {target.label}
                    {target.blockedReason ? ` — ${target.blockedReason}` : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="text-xs text-muted-foreground">
              {t('bots.move.noPairedComputers', 'No other paired computers')}
            </span>
          )
        }
      />

      {sourcePreflightError ? (
        <div className="border-t border-border/60 p-3 text-xs text-destructive">
          {sourcePreflightError}
        </div>
      ) : null}

      {sourcePreflight && sourcePreflight.unsafeHomeEntries.length > 0 ? (
        <div className="border-t border-border/60 p-3 text-xs text-destructive">
          {sourcePreflight.unsafeHomeEntries[0].reason}
        </div>
      ) : null}

      {blockers.length > 0 ? (
        <div className="flex flex-col gap-2 border-t border-border/60 p-3 text-xs">
          <p className="font-medium text-foreground">
            {t('bots.move.activeWorkTitle', 'Stop active work before moving')}
          </p>
          <ul className="list-disc pl-4 text-muted-foreground">
            {blockers.map((blocker) => (
              <li key={`${blocker.kind}-${blocker.id}`}>{blocker.label}</li>
            ))}
          </ul>
          <div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={
                busyPhase !== null ||
                !selectedTarget ||
                selectedTarget.blockedReason !== null ||
                sourcePreflight === null ||
                sourcePreflightError !== null ||
                sourcePreflight.unsafeHomeEntries.length > 0
              }
              onClick={() => onStartStage(true)}
            >
              {t('bots.move.stopAndStage', 'Stop active work & retry')}
            </Button>
          </div>
        </div>
      ) : null}

      {targets.some((entry) => entry.blockedReason !== null) && compatibleTargets.length === 0 ? (
        <div className="border-t border-border/60 px-3 py-2 text-xs text-muted-foreground">
          {targets.find((entry) => entry.blockedReason !== null)?.blockedReason}
        </div>
      ) : null}

      <SettingsInsetRow
        title={t('bots.move.destNamePreStageLabel', 'Name on destination')}
        wrapEnd="select"
        end={
          <Input
            value={destinationNameInput}
            onChange={(e) => setDestinationNameDraft(e.target.value)}
            disabled={busyPhase !== null}
            className="h-8 w-full @min-[440px]/settings-view:w-44"
          />
        }
      />

      <SettingsInsetRow
        title={t('bots.move.remapTitle', 'Reassign colliding IDs if needed')}
        detail={t(
          'bots.move.remapDetail',
          'Assign new IDs automatically if destination already has the same internal bot or chat IDs.'
        )}
        wrapDetail
        end={
          <Switch
            checked={allowIdRemap}
            onCheckedChange={setAllowIdRemap}
            size="compact"
            disabled={busyPhase !== null}
          />
        }
      />

      {stageError ? (
        <div className="border-t border-border/60 px-3 py-2 text-xs text-destructive">
          {stageError}
        </div>
      ) : null}

      {progressNote ? (
        <div className="flex items-center gap-1.5 border-t border-border/60 px-3 py-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          {progressNote}
        </div>
      ) : null}

      <div className="border-t border-border/60 p-3">
        <Button
          type="button"
          size="sm"
          disabled={
            busyPhase !== null ||
            !selectedTarget ||
            selectedTarget.blockedReason !== null ||
            sourcePreflight === null ||
            sourcePreflightError !== null ||
            sourcePreflight.unsafeHomeEntries.length > 0
          }
          onClick={() => onStartStage(false)}
        >
          {busyPhase === 'staging' ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {t('bots.move.prepareBtn', 'Prepare move')}
          <ArrowRight className="size-3.5" />
        </Button>
      </div>
    </>
  )
}
