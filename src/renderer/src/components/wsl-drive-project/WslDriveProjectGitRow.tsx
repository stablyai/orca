import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import type { ProjectUpdateArgs } from '#shared/project/project-types'
import { SettingsRow } from '../settings/form-controls/SettingsFormControls'
import { WslDriveLineEndingsChoice } from './WslDriveLineEndingsChoice'
import { WslDriveProjectBlockers } from './WslDriveProjectBlockers'
import { WslDriveWorktreeMoveCard } from './WslDriveWorktreeMoveCard'
import {
  offersLineEndings as canOfferLineEndings,
  useWorktreesToMoveFirst,
  WslDriveLinkedWorktrees
} from './WslDriveLinkedWorktrees'
import { WslDriveLinksOnWindows } from './WslDriveLinksOnWindows'
import { WslDriveWorktreesInDistro } from './WslDriveWorktreesInDistro'
import { useWindowsGitConversion } from './use-windows-git-conversion'

/**
 * Git row of a WSL-runtime project on a Windows drive: WSL Git there is ~300x slower and misses
 * Windows-side edits, so Orca offers Windows Git while terminals and agents stay in WSL.
 */
export function WslDriveProjectGitRow({
  projectId,
  repoIds,
  repoPath,
  resolution,
  runsWindowsGit,
  acceptsNewWork,
  updateProject,
  onMoveResultCleared
}: {
  projectId: string
  /** The project's repos, for leaving the pre-rollout Git split. */
  repoIds: readonly string[]
  repoPath: string
  resolution: ProjectExecutionRuntimeResolution
  /** The saved preference runs Orca's Git on Windows, even while `resolution` needs its distro back. */
  runsWindowsGit: boolean
  /** False in serve-only, after a live block or with the setting off: no new conversion. */
  acceptsNewWork: boolean
  updateProject: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  onMoveResultCleared: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const {
    legacy,
    leaveLegacy,
    step,
    check,
    convert,
    repairWorktrees,
    cancel,
    alignLineEndings,
    setAlignLineEndings
  } = useWindowsGitConversion({ projectId, repoIds, t, updateProject })
  const isWslDrive = isWslDriveProject(resolution, repoPath)
  const offersWindowsGit = isWslDrive && resolution.runtime.git !== 'windows-host' && acceptsNewWork
  const moveFirst = useWorktreesToMoveFirst(
    projectId,
    offersWindowsGit && (step.kind === 'idle' || step.kind === 'checking')
  )
  const linkedWorktrees = (distro: string, isDistroMissing: boolean): React.JSX.Element => (
    <WslDriveLinkedWorktrees
      key={projectId}
      {...{ projectId, repoIds, distro, isDistroMissing, runsWindowsGit, onMoveResultCleared }}
    />
  )
  if (!isWslDrive) {
    // Its distro is missing, but links on the Windows drive are still repairable without it.
    if (resolution.status === 'resolved' && resolution.runtime.kind !== 'wsl') {
      return isWindowsDrivePath(repoPath) ? (
        <WslDriveLinksOnWindows key={projectId} projectId={projectId} />
      ) : null
    }
    return resolution.status === 'repair-required' && isWindowsDrivePath(repoPath)
      ? linkedWorktrees(resolution.repair.preferredRuntime.distro ?? 'WSL', true)
      : null
  }
  if (resolution.runtime.git === 'windows-host') {
    return (
      <div className="space-y-2">
        <SettingsRow
          label={t('wslDriveProject.label', 'Git')}
          description={t(
            'wslDriveProject.converted',
            'Orca runs Git on Windows for this project. Terminals and agents still run in {{distro}}.',
            { distro: resolution.runtime.distro }
          )}
          control={null}
        />
        {linkedWorktrees(resolution.runtime.distro, false)}
      </div>
    )
  }
  // Leaving WSL needs no host, so only the way out of the distro shows; the offer does not.
  if (!offersWindowsGit) {
    return linkedWorktrees(resolution.runtime.distro, false)
  }
  const found = 'found' in step ? step.found : null
  const preview = found?.preview ?? null
  const offersLineEndings = found !== null && canOfferLineEndings(found)
  return (
    <div className="space-y-2">
      <SettingsRow
        label={t('wslDriveProject.label', 'Git')}
        alignTop
        description={
          legacy
            ? t(
                'wslDriveProject.legacyDescription',
                'Orca runs Git for this project on Windows, except workspace commands, which run in {{distro}}. Pick one Git for all of it; terminals and agents stay in {{distro}}.',
                { distro: resolution.runtime.distro }
              )
            : t(
                'wslDriveProject.description',
                'This project is on a Windows drive, where Git in WSL is slow and misses changes made in Windows. Use Git for Windows instead; terminals and agents stay in {{distro}}.',
                { distro: resolution.runtime.distro }
              )
        }
        control={
          preview ? null : (
            <div className="flex gap-2">
              {legacy ? (
                <Button type="button" variant="ghost" size="sm" onClick={leaveLegacy}>
                  {t('wslDriveProject.useWslGit', 'Use WSL Git')}
                </Button>
              ) : null}
              {moveFirst ? null : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={step.kind === 'checking'}
                  onClick={() => void check()}
                >
                  {t('wslDriveProject.useWindowsGit', 'Use Git for Windows')}
                </Button>
              )}
            </div>
          )
        }
      />
      {moveFirst ? (
        <WslDriveWorktreesInDistro
          distro={resolution.runtime.distro}
          paths={moveFirst}
          isDistroMissing={false}
          isChecking={step.kind === 'checking'}
          onCheck={() => void check()}
        />
      ) : null}
      {found && found.otherBlockers.length > 0 ? (
        <WslDriveProjectBlockers blockers={found.otherBlockers} onRepair={repairWorktrees} />
      ) : null}
      {found?.worktreeMoves ? (
        <WslDriveWorktreeMoveCard
          projectId={projectId}
          plan={found.worktreeMoves}
          runsWindowsGit={false}
          isChecking={step.kind !== 'review'}
          hasOtherBlockers={found.otherBlockers.length > 0}
          offersLineEndings={offersLineEndings}
          onCheck={check}
          onResultCleared={onMoveResultCleared}
        />
      ) : null}
      {preview && preview.blockers.length === 0 ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {t(
              'wslDriveProject.review',
              'Nothing in Orca changes for this project: its tabs, terminals, chats and workspaces stay as they are. Running terminals keep going.'
            )}
          </p>
          {offersLineEndings ? (
            <WslDriveLineEndingsChoice
              id={`wsl-drive-line-endings-${projectId}`}
              checked={alignLineEndings}
              onChange={setAlignLineEndings}
            />
          ) : null}
        </div>
      ) : null}
      {found ? (
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={cancel}>
            {t('wslDriveProject.cancel', 'Cancel')}
          </Button>
          {found.preview.blockers.length === 0 ? (
            <Button
              type="button"
              size="sm"
              disabled={step.kind !== 'review'}
              onClick={() => void convert(found)}
            >
              {t('wslDriveProject.confirm', 'Use Git for Windows')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function isWslDriveProject(
  resolution: ProjectExecutionRuntimeResolution,
  repoPath: string
): resolution is Extract<ProjectExecutionRuntimeResolution, { status: 'resolved' }> & {
  runtime: { kind: 'wsl' }
} {
  return (
    resolution.status === 'resolved' &&
    resolution.runtime.kind === 'wsl' &&
    isWindowsDrivePath(repoPath)
  )
}

function isWindowsDrivePath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path)
}
