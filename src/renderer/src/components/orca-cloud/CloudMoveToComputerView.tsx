// "Move to this computer" body: confirm what moves, the steps with elapsed time, then the result.
// A plain view (fixtures render it inline): CloudMoveToComputerDialog wraps the confirm step in the
// app's Dialog; the progress card (CloudMoveProgressCard) wraps the rest.
import React from 'react'
import { AlertTriangle, Check, Circle, Loader2, Monitor } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { InlineError } from '@/components/ui/inline-error'
import { formatElapsedTime } from '@/components/worktree-creation/worktree-creation-clock'
import { useTranslate } from '@/i18n/use-translate'
import { useArchiveTtlDays } from '@/lib/orca-cloud/archive-ttl'
import { cn } from '@/lib/class-names'
import {
  CLOUD_MOVE_STEPS,
  effectiveArchiveAfter,
  type CloudMoveState
} from '@/lib/orca-cloud/orca-cloud-move-store'
import { DEFAULT_ARCHIVE_TTL_DAYS } from './archive-snapshot-copy'
import { cloudMoveStepLabel, formatMoveSize } from './cloud-move-copy'
import { BulletList, CloudMovePartialResult } from './cloud-move-parts'
import { CloudMoveFailedBody } from './CloudMoveFailedBody'

export type CloudMoveConflicts = {
  /** The cloud branch is already checked out here: the move gets this new name instead. */
  branchCheckedOutLocally: { branch: string } | null
}

type OpenState = Exclude<CloudMoveState, { stage: 'closed' }>

/** The dialog's body for one state. Pure: actions come in as callbacks. */
export function CloudMoveToComputerView({
  state,
  conflicts,
  runningAgents,
  now,
  onConfirm,
  onCancel,
  onOpenFolder,
  onArchiveCloud,
  onOpenLocal,
  onClose,
  onArchiveAfterChange,
  onCancelMove,
  onReapply
}: {
  state: OpenState
  conflicts: CloudMoveConflicts
  /** Agents working in the cloud workspace now: archiving afterwards would stop them. */
  runningAgents: number
  now: number
  onConfirm: () => void
  onCancel: () => void
  onOpenFolder: (dir: string) => void
  onArchiveCloud: () => void
  onOpenLocal: (worktreeId: string) => void
  onClose: () => void
  onArchiveAfterChange: (archiveAfter: boolean) => void
  /** Cancel on a running move: stops it and removes what it left here. */
  onCancelMove: () => void
  /** "Apply changes again" on the same local worktree (failed apply, or partial result). */
  onReapply?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const archiveTtl = useArchiveTtlDays() ?? DEFAULT_ARCHIVE_TTL_DAYS

  if (state.stage === 'confirm') {
    const known = state.known
    const taken = conflicts.branchCheckedOutLocally
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          {t('orcaCloudMove.confirm.intro', 'This creates a local workspace from {{name}}:', {
            name: state.name
          })}
        </p>
        <BulletList
          items={[
            {
              key: 'branch',
              node: known?.branch
                ? t('orcaCloudMove.confirm.branchNamed', 'Branch {{branch}} and its commits', {
                    branch: known.branch
                  })
                : t('orcaCloudMove.confirm.branch', 'The branch and its commits')
            },
            {
              key: 'changes',
              node:
                known && known.uncommittedChanges > 0
                  ? t(
                      'orcaCloudMove.confirm.changesCount',
                      '{{count}} uncommitted changes, plus untracked files',
                      {
                        count: known.uncommittedChanges,
                        defaultValue_one: '{{count}} uncommitted change, plus untracked files'
                      }
                    )
                  : t('orcaCloudMove.confirm.changes', 'Uncommitted changes and untracked files')
            },
            {
              key: 'chats',
              node:
                known && known.chats > 0
                  ? t(
                      'orcaCloudMove.confirm.chatsContinue',
                      '{{count}} agent chats, so you can continue them here',
                      {
                        count: known.chats,
                        defaultValue_one: '{{count}} agent chat, so you can continue it here'
                      }
                    )
                  : t(
                      'orcaCloudMove.confirm.chatsContinueAny',
                      'Claude and Codex chats, so you can continue them here'
                    )
            }
          ]}
        />
        <p className="text-xs text-muted-foreground">
          {t('orcaCloudMove.confirm.ignoredStay', 'Ignored files stay in the cloud.')}
        </p>
        {taken ? (
          <InlineError
            tone="neutral"
            density="compact"
            title={t(
              'orcaCloudMove.confirm.branchTaken',
              '{{branch}} is already checked out on this computer',
              {
                branch: taken.branch
              }
            )}
            detail={t(
              'orcaCloudMove.confirm.branchTakenRenamed',
              'It gets a new name here. Chats already on this computer are kept.'
            )}
          />
        ) : null}
        {state.archived ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'orcaCloudMove.confirm.archivedStays',
              'It’s archived: Orca unarchives it to copy it, then archives it again.'
            )}
          </p>
        ) : (
          <div className="flex flex-col gap-0.5">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={effectiveArchiveAfter(state.archiveAfter, runningAgents)}
                onCheckedChange={(checked) => onArchiveAfterChange(checked === true)}
              />
              {t('orcaCloudMove.confirm.archiveAfter', 'Archive the cloud workspace afterwards')}
            </label>
            {runningAgents > 0 ? (
              <p className="pl-6 text-xs text-muted-foreground">
                {t('orcaCloudMove.confirm.stopsAgents', 'Stops {{count}} running agents', {
                  count: runningAgents,
                  defaultValue_one: 'Stops {{count}} running agent'
                })}
              </p>
            ) : null}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onCancel}>
            {t('orcaCloudMove.cancel', 'Cancel')}
          </Button>
          <Button size="sm" onClick={onConfirm}>
            <Monitor />
            {t('orcaCloudMove.confirm.action', 'Move')}
          </Button>
        </div>
      </div>
    )
  }

  if (state.stage === 'running') {
    const current = CLOUD_MOVE_STEPS.indexOf(state.step)
    const progress =
      state.step === 'downloading' && state.bytes
        ? state.totalBytes
          ? t('orcaCloudMove.bytesOf', '{{done}} of {{total}}', {
              done: formatMoveSize(state.bytes),
              total: formatMoveSize(state.totalBytes)
            })
          : formatMoveSize(state.bytes)
        : null
    return (
      <div className="flex flex-col gap-4">
        <ol
          className="flex flex-col gap-1.5 text-sm"
          aria-label={t('orcaCloudMove.steps', 'Steps')}
        >
          {CLOUD_MOVE_STEPS.filter((step) => !state.skipped.includes(step)).map((step) => {
            const index = CLOUD_MOVE_STEPS.indexOf(step)
            const done = index < current
            const active = index === current
            return (
              <li
                key={step}
                className={cn(
                  'flex items-center gap-2',
                  !active && !done && 'text-muted-foreground'
                )}
                aria-current={active ? 'step' : undefined}
              >
                {active ? (
                  <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden />
                ) : done ? (
                  <Check className="size-3.5" aria-hidden />
                ) : (
                  <Circle className="size-3.5" aria-hidden />
                )}
                <span>{cloudMoveStepLabel(step, t)}</span>
                <span className="sr-only">
                  {active
                    ? t('orcaCloudMove.stepState.active', 'in progress')
                    : done
                      ? t('orcaCloudMove.stepState.done', 'done')
                      : t('orcaCloudMove.stepState.pending', 'not started')}
                </span>
                {active && progress ? (
                  <span className="ml-auto text-xs tabular-nums text-muted-foreground" aria-hidden>
                    {progress}
                  </span>
                ) : null}
              </li>
            )
          })}
        </ol>
        {/* Announces step changes only; byte progress and time are visual (no chatter per chunk). */}
        <p className="sr-only" role="status">
          {cloudMoveStepLabel(state.step, t)}
        </p>
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs tabular-nums text-muted-foreground" aria-hidden>
            {t('orcaCloudMove.elapsed', '{{elapsed}} elapsed', {
              elapsed: formatElapsedTime(now - state.startedAt)
            })}
          </p>
          {state.cancel === 'available' ? (
            <Button variant="ghost" size="xs" onClick={onCancelMove}>
              {t('orcaCloudMove.cancel', 'Cancel')}
            </Button>
          ) : state.cancel === 'cancelling' ? (
            <Button variant="ghost" size="xs" aria-disabled aria-busy>
              <Loader2 className="motion-safe:animate-spin" aria-hidden />
              {t('orcaCloudMove.cancelling', 'Cancelling…')}
            </Button>
          ) : null}
        </div>
      </div>
    )
  }

  if (state.stage === 'failed') {
    return (
      <CloudMoveFailedBody
        state={state}
        onConfirm={onConfirm}
        onClose={onClose}
        onOpenLocal={onOpenLocal}
        onReapply={onReapply}
      />
    )
  }

  const { finished, prepared } = state
  const chats = finished.claudeSessions + finished.codexSessions
  const partial = finished.leftoverPatchDir
  const rows: { key: string; text: React.ReactNode; warn?: boolean }[] = [
    {
      key: 'branch',
      text:
        prepared.branch === prepared.cloudBranch || !prepared.cloudBranch
          ? t('orcaCloudMove.done.branch', 'Branch {{branch}}', { branch: prepared.branch })
          : t('orcaCloudMove.done.branchRenamed', 'Branch {{branch}} (renamed from {{cloud}})', {
              branch: prepared.branch,
              cloud: prepared.cloudBranch
            })
    }
  ]
  if (partial || finished.appliedStaged || finished.appliedUnstaged) {
    rows.push({
      key: 'changes',
      text: partial
        ? t('orcaCloudMove.done.changesPartial', 'Uncommitted changes, partly')
        : t('orcaCloudMove.done.changes', 'Uncommitted changes'),
      warn: Boolean(partial)
    })
  }
  if (finished.untrackedFiles > 0) {
    rows.push({
      key: 'untracked',
      text: t('orcaCloudMove.done.untracked', '{{count}} untracked files', {
        count: finished.untrackedFiles,
        defaultValue_one: '{{count}} untracked file'
      })
    })
  }
  if (chats > 0) {
    rows.push({
      key: 'chats',
      text: t('orcaCloudMove.done.chats', '{{count}} agent chats', {
        count: chats,
        defaultValue_one: '{{count}} agent chat'
      })
    })
  }
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-1 text-sm">
        {rows.map((row) => (
          <li key={row.key} className="flex items-start gap-2">
            {row.warn ? (
              <AlertTriangle
                className="mt-0.5 size-3.5 shrink-0 text-status-warning-text"
                aria-hidden
              />
            ) : (
              <Check className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <span>{row.text}</span>
          </li>
        ))}
      </ul>
      {partial ? (
        <CloudMovePartialResult
          folder={partial}
          conflicts={finished.conflicts ?? []}
          notWritten={finished.skippedUntracked ?? []}
          onOpenFolder={onOpenFolder}
          onReapply={onReapply}
        />
      ) : null}
      {finished.notMoved && finished.notMoved.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('orcaCloudMove.done.notMoved', 'Left in the cloud (links aren’t moved): {{files}}', {
            files: finished.notMoved.slice(0, 5).join(', ')
          })}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {state.archivedAfter
          ? t(
              'orcaCloudMove.done.archived',
              'Cloud workspace archived. It’s kept for {{count}} days, then deleted.',
              {
                count: archiveTtl,
                defaultValue_one:
                  'Cloud workspace archived. It’s kept for {{count}} day, then deleted.'
              }
            )
          : t(
              'orcaCloudMove.done.stillRunning',
              'The cloud workspace is still running and adding to your usage. Archive it if you’re done.'
            )}
      </p>
      <div className="flex justify-end gap-2">
        {state.archivedAfter ? null : (
          <Button variant="outline" size="sm" onClick={onArchiveCloud}>
            {t('orcaCloudMove.archive', 'Archive')}
          </Button>
        )}
        <Button
          size="sm"
          onClick={() => {
            onOpenLocal(state.localWorktreeId)
            onClose()
          }}
        >
          {t('orcaCloudMove.open', 'Open')}
        </Button>
      </div>
    </div>
  )
}
