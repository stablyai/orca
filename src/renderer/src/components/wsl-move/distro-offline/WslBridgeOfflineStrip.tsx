import React, { useState } from 'react'
import { Ellipsis, Unplug } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { runWithFinally } from '@/lib/run-with-finally'
import { openWslHostsSetting } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import type { Repo } from '#shared/repository/repo-types'
import { useOfflineWorkspaceWayOut } from '../../wsl-drive-project/use-offline-workspace-way-out'
import type { WslBridgeOfflineProject } from './OfflineWslProject'
import { useWslBridgeHostSetup } from '../wsl-bridge-host-setup'
import { useWslBridgeOfflineStep } from './use-wsl-bridge-offline-step'
import { useWslBridgeWayBack } from './use-wsl-bridge-way-back'
import { useWslBridgeOfflineActions } from './wsl-bridge-offline-actions'
import type { WslBridgeOfflineNextStep } from './wsl-bridge-offline'
import { WslBridgeOfflineMenu, wslBridgeOfflineTitle } from './WslBridgeOfflineIndicator'
import { useOfflineWorkspaceHostWayOut } from './use-offline-workspace-host-way-out'
import { useNoteWslBridgeOfflineStrip } from './wsl-bridge-offline-strip-shown'
import { useWorkspaceRunsTerminal } from './use-workspace-runs-terminal'

/** Steps the user may not be able to take; an untried move doesn't need the way back yet. */
const MAY_NOT_WORK: ReadonlySet<WslBridgeOfflineNextStep> = new Set([
  'convert',
  'drivePath',
  'noDrivePath',
  'cannotMove',
  'none'
])

function StripFrame({
  worktreeId,
  title,
  children,
  actions
}: {
  worktreeId: string
  title: string
  children: React.ReactNode
  actions: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const runsTerminal = useWorkspaceRunsTerminal(worktreeId)
  return (
    <div
      role="status"
      data-wsl-bridge-offline-strip=""
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border px-3 py-1.5 text-xs text-muted-foreground"
    >
      <div className="flex min-w-0 flex-[1_1_16rem] items-start gap-2">
        <Unplug className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <div className="min-w-0 wrap-anywhere">
          <p className="font-medium text-foreground">{title}</p>
          {children}
          {runsTerminal ? (
            <p>
              {t(
                'wslMove.offline.terminalsKeepWorking',
                'Terminals that are still running keep working until you close them.'
              )}
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">{actions}</div>
    </div>
  )
}

/** Under an offline project's tabs, whichever is open: why nothing works here, and what fixes it. */
export function WslBridgeOfflineStrip({
  worktreeId,
  project
}: {
  worktreeId: string
  project: WslBridgeOfflineProject
}): React.JSX.Element {
  const t = useTranslate()
  const { step, why, moveStatus } = useWslBridgeOfflineStep(project)
  const actions = useWslBridgeOfflineActions(step, project)
  const wayBack = useWslBridgeWayBack()
  const [acting, setActing] = useState(false)
  const setup = useWslBridgeHostSetup(
    project.distro,
    useAppStoreFields(
      [
        'activeView',
        'activeWorktreeId',
        'activePendingCreationId',
        'pendingWorktreeCreations',
        'startPages'
      ],
      (state) => selectWorkspaceShown(state, worktreeId)
    )
  )
  const busy = acting || setup.busy
  useNoteWslBridgeOfflineStrip(worktreeId, project.distro)
  const title = wslBridgeOfflineTitle(project, t)
  const run = (action: (typeof actions)[number]): void => {
    setActing(true)
    void runWithFinally(
      async () => action.run(),
      () => setActing(false)
    )
  }
  return (
    <StripFrame
      worktreeId={worktreeId}
      title={title}
      actions={
        <>
          {actions.map((action, index) => (
            <Button
              key={action.id}
              type="button"
              size="xs"
              variant={index === 0 ? 'default' : 'outline'}
              className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
              disabled={busy}
              onClick={() => run(action)}
            >
              {action.label}
            </Button>
          ))}
          {step === 'none' || step === 'finishRemoval' ? (
            <Button type="button" size="xs" onClick={openWslHostsSetting}>
              {t('wslMove.offline.openSettings', 'Open WSL hosts settings')}
            </Button>
          ) : null}
          {step === 'noDrivePath' || step === 'notInstalled' ? (
            <Button type="button" size="xs" variant="outline" onClick={project.onRemove}>
              {t('wslMove.offline.remove', 'Remove from Orca…')}
            </Button>
          ) : null}
          <WslBridgeOfflineMenu project={project} align="end">
            <Button type="button" variant="ghost" size="icon-xs" aria-label={title}>
              <Ellipsis className="size-3.5" aria-hidden />
            </Button>
          </WslBridgeOfflineMenu>
        </>
      }
    >
      <p>{why}</p>
      {moveStatus ? <p>{moveStatus}</p> : null}
      {MAY_NOT_WORK.has(step) || moveStatus ? <p>{wayBack}</p> : null}
      {setup.progress ? <p>{setup.progress}</p> : null}
    </StripFrame>
  )
}

/** A Windows-drive project's workspace inside WSL, which no move to a host takes. */
export function WslBridgeOfflineDriveProjectStrip({
  worktreeId,
  repo,
  path,
  distro,
  onRemove
}: {
  worktreeId: string
  repo: Pick<Repo, 'id'>
  path: string
  distro: string
  onRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { why, openMove } = useOfflineWorkspaceWayOut(repo, distro)
  const { wayOutHint, wayOutActions, wayBack } = useOfflineWorkspaceHostWayOut(distro, path)
  useNoteWslBridgeOfflineStrip(worktreeId, distro)
  return (
    <StripFrame
      worktreeId={worktreeId}
      title={t('wslMove.offline.workspaceTitle', 'Offline: inside {{distro}}', { distro })}
      actions={
        <>
          {openMove ? (
            <Button type="button" size="xs" onClick={openMove}>
              {t('wslMove.offline.moveToDrive', 'Move to your Windows drive…')}
            </Button>
          ) : null}
          {wayOutActions.map((action, index) => (
            <Button
              key={action.id}
              type="button"
              size="xs"
              variant={!openMove && index === 0 ? 'default' : 'outline'}
              className="h-auto min-h-6 max-w-full whitespace-normal wrap-anywhere"
              onClick={() => void action.run()}
            >
              {action.label}
            </Button>
          ))}
          <Button type="button" size="xs" variant="outline" onClick={onRemove}>
            {t('wslMove.offline.remove', 'Remove from Orca…')}
          </Button>
        </>
      }
    >
      <p>{why}</p>
      {wayOutHint ? <p>{wayOutHint}</p> : null}
      {wayBack ? <p>{wayBack}</p> : null}
    </StripFrame>
  )
}
