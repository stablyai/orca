import React, { useState } from 'react'
import { toast } from 'sonner'
import { MonitorCog } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isWslHostRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { WslDriveProjectPreview } from '../../../../shared/wsl-move/wsl-drive-project-types'
import type { WslDriveRuntimeAskProject } from '../../../../shared/wsl-move/wsl-drive-runtime-ask'
import { getProjectRuntimeSessionSummary } from '../settings/repository/runtime/repository-runtime-session-summary'
import { getRuntimeSessionWarning } from '../settings/repository/runtime/runtime-session-warning'
import { allocateEntryRequestId } from '../sidebar/project-admission/menu/launch-add-project-menu-action'
import {
  WslDriveProjectBlockers,
  wslDriveProjectBlockerRepairable
} from './WslDriveProjectBlockers'
import { useHoldWslSidebarAsk } from '../wsl-move/wsl-sidebar-ask-order'
import {
  reportWslWorktreeRepair,
  reportWslWorktreeRepairThrew
} from '../wsl-move/wsl-worktree-repair-feedback'
import {
  askSaveFailedToast,
  notNowWslDriveRuntimeAsk,
  storeAskWriteDeps,
  WSL_DRIVE_ASK_CARD_CLASS
} from './wsl-drive-runtime-ask-actions'
import { saveWindowsRuntime } from './wsl-drive-runtime-ask-writes'

type Step =
  | { kind: 'ask' }
  | { kind: 'checking' }
  | { kind: 'review'; preview: WslDriveProjectPreview }
  | { kind: 'converting'; preview: WslDriveProjectPreview }

/** The distro's WSL host, whose clone flow is the WSL choice for a Windows-drive project. */
function useWslHostIdForDistro(distro: string | null): ExecutionHostId | null {
  return useAppStore((s) => {
    const wanted = distro?.toLowerCase()
    const host = wanted
      ? s.runtimeEnvironments.find(
          (environment) =>
            isWslHostRuntimeEnvironment(environment) &&
            environment.orcadDeployment.distro.toLowerCase() === wanted
        )
      : undefined
    return host ? toRuntimeExecutionHostId(host.id) : null
  })
}

/** Live terminals and active tasks across the project's repos, as the runtime setting counts them. */
function useSessionCount(
  repoIds: readonly string[],
  field: 'liveTerminalCount' | 'activeTaskCount'
): number {
  return useAppStore((s) =>
    repoIds.reduce((sum, id) => sum + getProjectRuntimeSessionSummary(s, id)[field], 0)
  )
}

export function WslDriveRuntimeProjectAsk({
  ask
}: {
  ask: WslDriveRuntimeAskProject
}): React.JSX.Element {
  const t = useTranslate()
  const [step, setStep] = useState<Step>({ kind: 'ask' })
  // Off by default: once on Windows, only a WSL shell in this repo would read the setting.
  const [alignLineEndings, setAlignLineEndings] = useState(false)
  // An open review keeps the sidebar slot, so a newly eligible card can't unmount it mid-decision.
  useHoldWslSidebarAsk('wsl-drive-runtime', step.kind !== 'ask')
  const hostId = useWslHostIdForDistro(ask.distro)
  const { projectId, displayName: name, cloneUrl, hasWslFolder } = ask
  const repoIds = useAppStore(
    (s) => s.projects.find((project) => project.id === projectId)?.sourceRepoIds
  )
  const liveTerminalCount = useSessionCount(repoIds ?? [], 'liveTerminalCount')
  const activeTaskCount = useSessionCount(repoIds ?? [], 'activeTaskCount')
  const sessionWarning = getRuntimeSessionWarning({ liveTerminalCount, activeTaskCount }, t)
  const distro = ask.distro ?? 'WSL'
  const check = async (): Promise<void> => {
    setStep({ kind: 'checking' })
    try {
      setStep({
        kind: 'review',
        preview: await window.api.wslDriveProject.preview(projectId, 'windows')
      })
    } catch {
      setStep({ kind: 'ask' })
      toast.error(t('wslDriveProject.checkFailed', 'Orca could not check this project.'))
    }
  }
  const convert = async (preview: WslDriveProjectPreview): Promise<void> => {
    setStep({ kind: 'converting', preview })
    try {
      const result = await window.api.wslDriveProject.convert({
        projectId,
        alignLineEndings: false,
        target: 'windows'
      })
      if (!result.ok) {
        setStep({ kind: 'review', preview: { ...preview, blockers: result.blockers } })
        return
      }
      // Success unmounts this card: the project no longer runs in WSL.
      if (!(await saveWindowsRuntime(storeAskWriteDeps(), projectId))) {
        setStep({ kind: 'review', preview })
        askSaveFailedToast()
        return
      }
      if (alignLineEndings) {
        // Only now, so a failed runtime save never leaves the repo's config changed.
        await window.api.wslDriveProject.alignLineEndings(projectId).catch(() => {
          toast.error(
            t(
              'wslDriveRuntimeAsk.project.lineEndingsFailed',
              'Orca could not set core.autocrlf in this repo.'
            )
          )
        })
      }
    } catch {
      setStep({ kind: 'review', preview })
      askSaveFailedToast()
    }
  }
  // Git for Windows rewrites the WSL-made links, then the project is checked again.
  const repairWorktrees = async (repoId: string): Promise<void> => {
    try {
      const result = await window.api.wslDriveProject.repairWorktrees({
        projectId,
        repoId,
        target: 'windows'
      })
      if (reportWslWorktreeRepair(result, t)) {
        await check()
      }
    } catch {
      reportWslWorktreeRepairThrew(t)
    }
  }
  const clone = (): void => {
    if (hostId) {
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
  const preview = step.kind === 'review' || step.kind === 'converting' ? step.preview : null
  const offersLineEndings = preview?.repos.some(
    (repo) => repo.windowsAutocrlf === 'true' && repo.localAutocrlf === null
  )
  return (
    <section
      aria-label={t('wslDriveRuntimeAsk.project.title', 'Run {{name}} on Windows', { name })}
      data-testid="wsl-drive-runtime-ask-project"
      className={WSL_DRIVE_ASK_CARD_CLASS}
    >
      <div className="flex items-start gap-2">
        <MonitorCog className="mt-px size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1 space-y-1.5 text-xs leading-snug">
          <p className="font-semibold">
            {t('wslDriveRuntimeAsk.project.title', 'Run {{name}} on Windows', { name })}
          </p>
          <p className="text-muted-foreground">
            {t(
              'wslDriveRuntimeAsk.project.why',
              '{{name}} is on a Windows drive but runs in {{distro}}. Orca is ending support for that, so run it on Windows instead (recommended). Agents may need you to sign in again on Windows.',
              { name, distro }
            )}
          </p>
          {hasWslFolder ? (
            <p className="text-muted-foreground">
              {t(
                'wslDriveRuntimeAsk.project.wslFolder',
                'Part of {{name}} is inside {{distro}}, so it can’t switch to Windows as a whole. Clone its Windows-drive repository into {{distro}}, or remove the WSL folder from the project first.',
                { name, distro }
              )}
            </p>
          ) : null}
          {preview === null ? (
            <p className="text-muted-foreground">
              {hostId
                ? t(
                    'wslDriveRuntimeAsk.project.cloneOffer',
                    'To keep working in {{distro}}, clone the repository into it instead. Uncommitted work is not copied over.',
                    { distro }
                  )
                : t(
                    'wslDriveRuntimeAsk.project.cloneLater',
                    'To keep working in {{distro}}, add it as a WSL host in Settings and clone the repository there. Uncommitted work is not copied over.',
                    { distro }
                  )}
            </p>
          ) : null}
          {preview?.blockers.some(wslDriveProjectBlockerRepairable) ? (
            <p className="text-muted-foreground">
              {t(
                'wslDriveRuntimeAsk.project.repairOneWay',
                'Repair can’t be undone: those workspaces then work only with Git for Windows.'
              )}
            </p>
          ) : null}
          {preview && preview.blockers.length > 0 ? (
            <WslDriveProjectBlockers blockers={preview.blockers} onRepair={repairWorktrees} />
          ) : null}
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
                  <Button type="button" size="xs" variant="outline" onClick={clone}>
                    {t('wslDriveRuntimeAsk.project.clone', 'Clone into {{distro}}', { distro })}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={step.kind === 'checking'}
                  onClick={() => void notNowWslDriveRuntimeAsk().catch(askSaveFailedToast)}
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
        </div>
      </div>
    </section>
  )
}
