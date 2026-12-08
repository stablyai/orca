import React, { useState } from 'react'
import { toast } from 'sonner'
import { MonitorCog } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isWslHostRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { WslDriveProjectPreview } from '../../../../shared/wsl-move/wsl-drive-project-types'
import type { WslDriveRuntimeAskProject } from '../../../../shared/wsl-move/wsl-drive-runtime-ask'
import { wslDriveProjectBlockerMessage } from './wsl-drive-project-copy'
import { notNowWslDriveRuntimeAsk, WSL_DRIVE_ASK_CARD_CLASS } from './wsl-drive-runtime-ask-actions'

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

/** Saves the explicit Windows runtime and drops the project's pre-rollout Git split, which no longer applies. */
async function saveWindowsRuntime(projectId: string): Promise<boolean> {
  const { projects, updateProject, updateSettings, settings } = useAppStore.getState()
  const saved = await updateProject(
    projectId,
    { localWindowsRuntimePreference: { kind: 'windows-host' } },
    LOCAL_EXECUTION_HOST_ID
  )
  if (saved === false) {
    return false
  }
  const repoIds = projects.find((project) => project.id === projectId)?.sourceRepoIds ?? []
  const legacy = settings?.wslDriveLegacyGitRepoIds ?? []
  if (legacy.some((id) => repoIds.includes(id))) {
    void updateSettings({ wslDriveLegacyGitRepoIds: legacy.filter((id) => !repoIds.includes(id)) })
  }
  return true
}

export function WslDriveRuntimeProjectAsk({
  ask
}: {
  ask: WslDriveRuntimeAskProject
}): React.JSX.Element {
  const t = useTranslate()
  const [step, setStep] = useState<Step>({ kind: 'ask' })
  const [alignLineEndings, setAlignLineEndings] = useState(true)
  const hostId = useWslHostIdForDistro(ask.distro)
  const { projectId, displayName: name } = ask
  const distro = ask.distro ?? 'WSL'
  const failed = (): void => {
    toast.error(t('wslDriveRuntimeAsk.saveFailed', "Couldn't save your choice. Try again."))
  }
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
        alignLineEndings,
        target: 'windows'
      })
      if (!result.ok) {
        setStep({ kind: 'review', preview: { ...preview, blockers: result.blockers } })
        return
      }
      // Success unmounts this card: the project no longer runs in WSL.
      if (!(await saveWindowsRuntime(projectId))) {
        setStep({ kind: 'review', preview })
        failed()
      }
    } catch {
      setStep({ kind: 'review', preview })
      failed()
    }
  }
  const clone = (): void => {
    if (hostId) {
      useAppStore
        .getState()
        .openModal('add-repo', { entryRequest: { id: Date.now(), kind: 'clone', hostId } })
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
          {preview === null ? (
            <p className="text-muted-foreground">
              {hostId
                ? t(
                    'wslDriveRuntimeAsk.project.cloneOffer',
                    'To keep working in {{distro}}, clone the repository into it instead.',
                    { distro }
                  )
                : t(
                    'wslDriveRuntimeAsk.project.cloneLater',
                    'To keep working in {{distro}}, add it as a WSL host in Settings and clone the repository there.',
                    { distro }
                  )}
            </p>
          ) : null}
          {preview && preview.blockers.length > 0 ? (
            <div role="alert" className="space-y-1 text-muted-foreground">
              {preview.blockers.map((blocker) => (
                <p key={`${blocker.kind}:${'repoId' in blocker ? blocker.repoId : ''}`}>
                  {wslDriveProjectBlockerMessage(blocker, t)}
                </p>
              ))}
            </div>
          ) : null}
          {preview && preview.blockers.length === 0 ? (
            <>
              <p className="text-muted-foreground">
                {t(
                  'wslDriveRuntimeAsk.project.review',
                  'New terminals and agents in {{name}} start on Windows. Its tabs, chats and workspaces stay; running terminals keep going until you close them.',
                  { name }
                )}
              </p>
              {offersLineEndings ? (
                <div className="flex items-start gap-2">
                  <Checkbox
                    id={`wsl-drive-ask-line-endings-${projectId}`}
                    checked={alignLineEndings}
                    onCheckedChange={(checked) => setAlignLineEndings(checked === true)}
                  />
                  <Label htmlFor={`wsl-drive-ask-line-endings-${projectId}`}>
                    {t(
                      'wslDriveProject.lineEndings',
                      'Also set core.autocrlf in this repo, so git in WSL terminals stops showing every file as changed.'
                    )}
                  </Label>
                </div>
              ) : null}
            </>
          ) : null}
          <div className="flex flex-wrap gap-1.5">
            {preview === null ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  disabled={step.kind === 'checking'}
                  onClick={() => void check()}
                >
                  {t('wslDriveRuntimeAsk.project.runOnWindows', 'Run on Windows')}
                </Button>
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
                  onClick={() => void notNowWslDriveRuntimeAsk({ projectId }).catch(failed)}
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
                    {t('wslDriveRuntimeAsk.project.confirm', 'Run on Windows')}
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
