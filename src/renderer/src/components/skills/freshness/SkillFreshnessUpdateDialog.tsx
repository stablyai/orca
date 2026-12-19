import { useState, useSyncExternalStore } from 'react'
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw } from 'lucide-react'
import type {
  BundledSkillOutcome,
  BundledSkillPlan
} from '../../../../../shared/skills/bundled/bundled-skill-plan'
import { summarizeBundledSkillPlan } from '../../../../../shared/skills/bundled/bundled-skill-summary'
import { bundledSkillRegistration } from '@/hooks/skills/runtime/use-bundled-skill-registration'
import {
  useSkillFreshness,
  type SkillFreshnessState
} from '@/hooks/skills/freshness/useSkillFreshness'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'
import { bundledSkillTargetKey } from '@/lib/skills/runtime/bundled-skill-target'
import type { BundledSkillUnsupportedReason } from '@/runtime/skills/bundled/runtime-bundled-skills-client'
import { notifyInstalledAgentSkillsChanged } from '@/hooks/skills/discovery/installed-agent-skill-discovery'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import type { SkillRowPhase } from './SkillUpdateRow'
import { SkillUpdateRows } from './SkillUpdateRows'
import { SummaryHeadline } from './skill-freshness-summary-headline'
import { updateActionLabel, updatedSkillsLabel } from './skill-plan-op-copy'
import {
  acknowledgeLatestSkillUpdateRun,
  acknowledgeSkillUpdateRun,
  startSkillUpdateRun,
  useSkillUpdateRun,
  type SkillUpdateRun
} from './skill-update-run-store'
import {
  consumeSkillFreshnessUpdateDialogRequest,
  getSkillFreshnessUpdateDialogOpenRequest,
  subscribeSkillFreshnessUpdateDialog
} from './skill-freshness-update-dialog'
import { useReviewedSkillPlan } from './use-reviewed-skill-plan'
import { skillBackupLocation, useSkillBackupHost } from './skill-backup-location'

function RunHeadline({ run }: { run: SkillUpdateRun }): React.JSX.Element | null {
  const t = useTranslate()
  if (run.state === 'running') {
    return (
      <div className="flex items-center gap-2 text-sm font-medium text-foreground">
        <Loader2 className="size-4 animate-spin text-muted-foreground" />
        {t('auto.components.skills.SkillFreshnessUpdateDialog.progressAria', 'Updating skills')}
      </div>
    )
  }
  if (run.state === 'done' && run.summary.ok && !run.needsAttention) {
    return (
      <div className="flex items-center gap-2 text-sm font-medium text-foreground">
        <CheckCircle2 className="size-4 text-status-success" />
        {updatedSkillsLabel(run.summary, t)}
      </div>
    )
  }
  if (run.state === 'done') {
    return (
      <div className="flex items-center gap-2 text-sm font-medium text-foreground">
        <AlertTriangle className="size-4 text-amber-600 dark:text-amber-400" />
        {run.summary.ok
          ? t('auto.components.skills.skillPlanOpCopy.needsAttention', 'Needs attention')
          : t(
              'auto.components.skills.SkillFreshnessUpdateDialog.finishedWithProblems',
              'Some skills need attention'
            )}
      </div>
    )
  }
  if (run.state === 'error') {
    return (
      <div className="space-y-1">
        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
          <AlertTriangle className="size-4 text-destructive" />
          {t(
            'auto.components.skills.SkillFreshnessUpdateDialog.errorTitle',
            "The update didn't finish"
          )}
        </div>
        <p className="[overflow-wrap:anywhere] font-mono text-[11px] leading-relaxed text-muted-foreground">
          {run.message}
        </p>
      </div>
    )
  }
  return null
}

function skillRowPhase(run: SkillUpdateRun): SkillRowPhase {
  return run.state === 'idle' ? 'plan' : run.state === 'running' ? 'pending' : 'result'
}

function runOutcomes(run: SkillUpdateRun): ReadonlyMap<string, BundledSkillOutcome> {
  return new Map(
    run.state === 'done' ? run.result.skills.map((outcome) => [outcome.name, outcome]) : []
  )
}

type ReviewTarget = Pick<SkillFreshnessState, 'targetKey' | 'registration'>

/** Hold the previous plan while replanning to preserve result rows; only the live plan may authorize Update. */
function useHeldSkillPlan(
  plan: BundledSkillPlan | null,
  owner: ReviewTarget
): [BundledSkillPlan | null, () => void] {
  const [held, setHeld] = useState<{ plan: BundledSkillPlan; owner: ReviewTarget } | null>(null)
  if (plan && (plan !== held?.plan || owner !== held.owner)) {
    setHeld({ plan, owner })
  }
  // Why the key: another host's rows must never stand in for this one's.
  const heldPlan = held?.owner === owner ? held.plan : null
  return [plan ?? heldPlan, () => setHeld(null)]
}

function DialogHeadline({
  run,
  unsupported,
  error,
  plan
}: {
  run: SkillUpdateRun
  unsupported: BundledSkillUnsupportedReason | null
  error: string | null
  plan: BundledSkillPlan | null
}): React.JSX.Element | null {
  const t = useTranslate()
  if (run.state !== 'idle') {
    return <RunHeadline run={run} />
  }
  if (unsupported) {
    return (
      <p className="text-xs text-muted-foreground">
        {unsupported === 'connect-host'
          ? t(
              'auto.components.skills.SkillFreshnessUpdateDialog.connectHost',
              'Connect to this SSH host to check its Orca skills.'
            )
          : t(
              'auto.components.skills.SkillFreshnessUpdateDialog.updateServer',
              'Update Orca on the server to update its Orca skills.'
            )}
      </p>
    )
  }
  return error ? (
    <p className="min-w-0 [overflow-wrap:anywhere] text-xs text-destructive">{error}</p>
  ) : (
    <SummaryHeadline plan={plan} />
  )
}

function SkillUpdateFooter({
  showResult,
  isRunning,
  checking,
  updatePlan,
  canUpdate,
  onRecheck,
  onClose,
  onUpdate
}: {
  showResult: boolean
  isRunning: boolean
  checking: boolean
  updatePlan: BundledSkillPlan | null
  canUpdate: boolean
  onRecheck: () => void
  onClose: () => void
  onUpdate: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DialogFooter className="sm:justify-between">
      {showResult ? (
        <span />
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isRunning || checking}
          onClick={onRecheck}
        >
          <RefreshCw className={checking ? 'animate-spin' : undefined} />
          {t('auto.components.skills.SkillFreshnessUpdateDialog.checkNow', 'Re-check')}
        </Button>
      )}
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant={showResult ? 'default' : 'ghost'}
          size="sm"
          onClick={onClose}
        >
          {showResult
            ? t('auto.components.skills.SkillFreshnessUpdateDialog.done', 'Done')
            : t('auto.components.skills.SkillFreshnessUpdateDialog.close', 'Close')}
        </Button>
        {!showResult && updatePlan ? (
          <Button type="button" size="sm" disabled={!canUpdate} onClick={onUpdate}>
            {isRunning
              ? t('auto.components.skills.SkillFreshnessUpdateDialog.updating', 'Updating…')
              : updateActionLabel(updatePlan, t)}
          </Button>
        ) : null}
      </div>
    </DialogFooter>
  )
}

export function SkillFreshnessUpdateDialog(): React.JSX.Element {
  const t = useTranslate()
  const activeTarget = useActiveProjectSkillRuntime().bundledSkillTarget
  const openRequest = useSyncExternalStore(
    subscribeSkillFreshnessUpdateDialog,
    getSkillFreshnessUpdateDialogOpenRequest,
    getSkillFreshnessUpdateDialogOpenRequest
  )
  const open = openRequest !== null
  const target = openRequest?.target === undefined ? activeTarget : openRequest.target
  const targetKey = target ? bundledSkillTargetKey(target) : null
  const state = useSkillFreshness(target)
  const run = useSkillUpdateRun(targetKey)
  const [force, setForce] = useState<string[]>([])
  // Why: Replace choices name one host's paths, so another host starts without them.
  const [owner, setOwner] = useState<ReviewTarget>({ targetKey, registration: state.registration })
  if (owner.targetKey !== targetKey || owner.registration !== state.registration) {
    setOwner({ targetKey, registration: state.registration })
    setForce([])
  }
  const reviewed = useReviewedSkillPlan(target, state.plan, force, state.registration)

  const [shownPlan, releaseHeldPlan] = useHeldSkillPlan(reviewed.plan, owner)
  const shownSummary = shownPlan ? summarizeBundledSkillPlan(shownPlan) : null
  const backupHost = useSkillBackupHost(target)
  const [showLocations, setShowLocations] = useState(false)
  const phase = skillRowPhase(run)
  const isRunning = phase === 'pending'
  const showResult = phase === 'result'
  const needsAttention = run.state === 'done' && run.needsAttention
  const livePlan = reviewed.plan
  const canUpdate =
    !isRunning &&
    (!showResult || needsAttention) &&
    livePlan !== null &&
    !reviewed.loading &&
    summarizeBundledSkillPlan(livePlan).hasWork

  const handleOpenChange = (next: boolean): void => {
    if (next) {
      return
    }
    // Why: closing never cancels; the status-bar segment carries a running update.
    consumeSkillFreshnessUpdateDialogRequest()
    setForce([])
    setShowLocations(false)
    if (run.state === 'idle') {
      releaseHeldPlan()
    }
    if (showResult && targetKey) {
      acknowledgeSkillUpdateRun(targetKey)
    }
    // A settled run on another host would otherwise hold the status bar, which opens this one.
    acknowledgeLatestSkillUpdateRun()
    notifyInstalledAgentSkillsChanged()
  }

  const handleUpdate = (): void => {
    if (!livePlan || !target || bundledSkillRegistration(target) !== state.registration) {
      return
    }
    void startSkillUpdateRun({
      target,
      // Why: only skills with work describe the in-flight run.
      names: summarizeBundledSkillPlan(livePlan)
        .skills.filter((skill) => skill.state !== 'current')
        .map((skill) => skill.name),
      planDigest: livePlan.planDigest,
      force,
      remoteBackup:
        backupHost.kind === 'remote'
          ? { host: backupHost.name, homeDirectory: livePlan.homeDirectory }
          : undefined
    })
  }

  const handleRecheck = (): void => {
    if (targetKey) {
      acknowledgeSkillUpdateRun(targetKey)
    }
    setForce([])
    void state.refresh()
  }

  const replace = {
    isReplaced: (path: string) => force.includes(path),
    onReplaceChange: (path: string, next: boolean) => {
      // Why: a choice made on the result starts a new review of the re-planned skills.
      if (showResult && targetKey) {
        acknowledgeSkillUpdateRun(targetKey)
      }
      setForce((previous) =>
        next ? [...new Set([...previous, path])].sort() : previous.filter((item) => item !== path)
      )
    }
  }

  const error = reviewed.error ?? state.error
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        closeButtonVariant="minimize"
        className="scrollbar-sleek max-h-[85vh] overflow-y-auto sm:max-w-xl"
      >
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.skills.SkillFreshnessUpdateDialog.title', 'Update skills')}
          </DialogTitle>
        </DialogHeader>

        <DialogHeadline run={run} unsupported={state.unsupported} error={error} plan={livePlan} />

        {shownPlan && shownSummary && shownSummary.skills.length > 0 ? (
          <SkillUpdateRows
            skills={shownSummary.skills}
            unforcedPlan={state.plan}
            hasWork={shownSummary.hasWork}
            phase={phase}
            outcomes={runOutcomes(run)}
            replace={replace}
            showLocations={showLocations}
            onToggleLocations={() => setShowLocations((previous) => !previous)}
            backup={skillBackupLocation(shownPlan.homeDirectory, backupHost)}
          />
        ) : null}

        <SkillUpdateFooter
          showResult={showResult && !needsAttention}
          isRunning={isRunning}
          checking={state.loading}
          updatePlan={shownSummary?.hasWork ? shownPlan : null}
          canUpdate={canUpdate}
          onRecheck={handleRecheck}
          onClose={() => handleOpenChange(false)}
          onUpdate={handleUpdate}
        />
      </DialogContent>
    </Dialog>
  )
}
