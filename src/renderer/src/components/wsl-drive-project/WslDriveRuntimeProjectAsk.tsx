import React from 'react'
import { MonitorCog } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { WslDriveRuntimeAskProject } from '#shared/wsl-move/wsl-drive-runtime-ask'
import { getRuntimeSessionWarning } from '../settings/repository/runtime/runtime-session-warning'
import { allocateEntryRequestId } from '../sidebar/project-admission/menu/launch-add-project-menu-action'
import {
  WslDriveProjectBlockers,
  wslDriveProjectBlockerRepairable
} from './WslDriveProjectBlockers'
import { WslDriveMoveWorktreesFirst } from './WslDriveMoveWorktreesFirst'
import {
  looksInDistro,
  withoutRepair,
  withoutWorktrees,
  worktreesInDistro
} from './wsl-worktrees-in-distro'
import { useHoldWslSidebarAsk } from '../wsl-move/sidebar-prompts/wsl-sidebar-ask-order'
import { SidebarNoticeCard } from '../sidebar/SidebarNoticeCard'
import {
  answerWslDriveRuntimeAsk,
  askSaveFailedToast,
  notNowWslDriveRuntimeAsk
} from './wsl-drive-runtime-ask-actions'
import { useRunProjectOnWindows } from './use-run-project-on-windows'
import { WslDriveRuntimeAskNotes } from './WslDriveRuntimeAskNotes'
import { WslDriveHostFolderChoice, WslDriveHostFolderConfirm } from './WslDriveHostFolderChoice'
import { useSessionCount, useWslHostIdForDistro } from './wsl-drive-runtime-project-ask-hooks'

export function WslDriveRuntimeProjectAsk({
  ask,
  onReviewing
}: {
  ask: WslDriveRuntimeAskProject
  onReviewing: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { step, setStep, check, convert, repairWorktrees, alignLineEndings, setAlignLineEndings } =
    useRunProjectOnWindows(ask.projectId, t, onReviewing)
  // An open review keeps the sidebar slot, so a newly eligible card can't unmount it mid-decision.
  useHoldWslSidebarAsk('wsl-drive-runtime', step.kind !== 'ask')
  const hostId = useWslHostIdForDistro(ask.distro)
  const { projectId, displayName: name, cloneUrl, hasWslFolder, otherDistro, runsWindowsGit } = ask
  const repoIds = useAppStoreKey(
    'projects',
    (projects) => projects.find((project) => project.id === projectId)?.sourceRepoIds
  )
  const liveTerminalCount = useSessionCount(repoIds ?? [], 'liveTerminalCount')
  const activeTaskCount = useSessionCount(repoIds ?? [], 'activeTaskCount')
  const sessionWarning = getRuntimeSessionWarning({ liveTerminalCount, activeTaskCount }, t)
  const distro = ask.distro ?? 'WSL'
  const clone = (): void => {
    if (hostId) {
      // Choosing Clone answers this card, so a global ask it held back may show.
      void answerWslDriveRuntimeAsk(projectId).catch(askSaveFailedToast)
      useAppStore.getState().openModal('add-repo', {
        entryRequest: {
          id: allocateEntryRequestId(),
          kind: 'clone',
          hostId,
          ...(cloneUrl ? { cloneUrl } : {})
        }
      })
    }
  }
  if (step.kind === 'host-folder') {
    return (
      <WslDriveHostFolderConfirm
        {...{ projectId, name, distro }}
        folder={step.folder}
        onClose={() => setStep({ kind: 'ask' })}
      />
    )
  }
  const preview = step.kind === 'review' || step.kind === 'converting' ? step.preview : null
  const toMove = preview ? worktreesInDistro(projectId, preview.blockers) : null
  // On WSL Git, the move also takes those on a drive.
  const blockers =
    toMove && !runsWindowsGit
      ? withoutRepair(preview?.blockers ?? [])
      : withoutWorktrees(preview?.blockers ?? [], looksInDistro(projectId))
  const needsRepair = blockers.some(wslDriveProjectBlockerRepairable)
  const offersLineEndings = preview?.repos.some(
    (repo) => repo.windowsAutocrlf === 'true' && repo.localAutocrlf === null
  )
  return (
    <SidebarNoticeCard
      icon={MonitorCog}
      label={t('wslDriveRuntimeAsk.project.title', 'Run {{name}} on Windows', { name })}
      testId="wsl-drive-runtime-ask-project"
    >
      <p className="font-semibold">
        {t('wslDriveRuntimeAsk.project.title', 'Run {{name}} on Windows', { name })}
      </p>
      <WslDriveRuntimeAskNotes
        name={name}
        distro={distro}
        otherDistro={otherDistro}
        hasWslFolder={hasWslFolder}
        runsWindowsGit={runsWindowsGit}
        cloneOffer={preview === null ? (hostId ? 'now' : 'later') : null}
      />
      {needsRepair && !runsWindowsGit ? (
        <p className="text-muted-foreground">
          {t(
            'wslDriveRuntimeAsk.project.repairOneWay',
            'Repair can’t be undone: those workspaces then work only with Git for Windows.'
          )}
        </p>
      ) : null}
      {blockers.length > 0 ? (
        <WslDriveProjectBlockers
          blockers={blockers}
          onRepair={repairWorktrees}
          afterConversion={runsWindowsGit}
        />
      ) : null}
      {toMove && !needsRepair ? <WslDriveMoveWorktreesFirst distro={distro} {...toMove} /> : null}
      {preview && preview.blockers.length === 0 ? (
        <>
          <p className="text-muted-foreground">
            {t(
              'wslDriveRuntimeAsk.project.review',
              'New terminals and agents in {{name}} start on Windows. Its tabs and workspaces stay, but chats started in WSL can’t be resumed on Windows.',
              { name }
            )}
          </p>
          {sessionWarning ? <p className="text-muted-foreground">{sessionWarning}</p> : null}
          {offersLineEndings ? (
            <div className="flex items-start gap-2">
              <Checkbox
                id={`wsl-drive-ask-line-endings-${projectId}`}
                checked={alignLineEndings}
                onCheckedChange={(checked) => setAlignLineEndings(checked === true)}
              />
              <Label htmlFor={`wsl-drive-ask-line-endings-${projectId}`}>
                {t(
                  'wslDriveRuntimeAsk.project.lineEndings',
                  'Also save core.autocrlf=true in this repo, so Git run from a WSL shell agrees with Git for Windows on line endings.'
                )}
              </Label>
            </div>
          ) : null}
        </>
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        {preview === null ? (
          <>
            {hasWslFolder ? null : (
              <Button
                type="button"
                size="xs"
                disabled={step.kind === 'checking'}
                onClick={() => void check()}
              >
                {t('wslDriveRuntimeAsk.project.runOnWindows', 'Run on Windows')}
              </Button>
            )}
            {hostId ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={step.kind === 'checking'}
                onClick={clone}
              >
                {t('wslDriveRuntimeAsk.project.clone', 'Clone into {{distro}}', { distro })}
              </Button>
            ) : null}
            {hostId && !hasWslFolder ? (
              <WslDriveHostFolderChoice
                {...{ projectId, distro, hostId }}
                disabled={step.kind === 'checking'}
                onChoose={(folder) => setStep({ kind: 'host-folder', folder })}
              />
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={step.kind === 'checking'}
              onClick={() => void notNowWslDriveRuntimeAsk(projectId).catch(askSaveFailedToast)}
            >
              {t('wslDriveRuntimeAsk.notNow', 'Not now')}
            </Button>
          </>
        ) : (
          <>
            {preview.blockers.length === 0 ? (
              <Button
                type="button"
                size="xs"
                disabled={step.kind === 'converting'}
                onClick={() => void convert(preview)}
              >
                {sessionWarning
                  ? t(
                      'auto.components.settings.ProjectWindowsRuntimeSetting.applyRuntimeChange',
                      'Apply runtime change'
                    )
                  : t('wslDriveRuntimeAsk.project.confirm', 'Run on Windows')}
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={step.kind === 'converting'}
              onClick={() => setStep({ kind: 'ask' })}
            >
              {t('wslDriveProject.cancel', 'Cancel')}
            </Button>
          </>
        )}
      </div>
    </SidebarNoticeCard>
  )
}
