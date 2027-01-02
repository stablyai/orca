import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { Project, ProjectUpdateArgs } from '#shared/project/project-types'

import {
  type LocalWindowsRuntimePreference,
  normalizeGlobalWindowsRuntimeDefault,
  normalizeProjectRuntimePreference
} from '#shared/execution-host/project-runtime-preference'
import { resolveProjectExecutionRuntime } from '#shared/execution-host/project-execution-runtime'
import { useState } from 'react'
import { toast } from 'sonner'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { SettingsRow, SettingsSegmentedControl } from '../../form-controls/SettingsFormControls'
import type { ProjectRuntimeSessionSummary } from './repository-runtime-session-summary'
import { getRuntimeSessionWarning, hasActiveRuntimeSessions } from './runtime-session-warning'
import { useWslHostsSettingOn } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { projectRuntimeRepairSentence } from '#shared/execution-host/project-runtime-repair-message'
import {
  projectLeavesWslForGood,
  projectRuntimeChoices,
  wslRuntimeLeaveCopy,
  wslRuntimeRetiredHint
} from '../../general/project-runtime/wsl-runtime-retired-choices'
import { useWslRuntimeRetired } from '../../general/project-runtime/use-wsl-runtime-retired'
import { RuntimeChangeConfirm } from '../../general/project-runtime/RuntimeChangeConfirm'

type ProjectRuntimeSegment = LocalWindowsRuntimePreference['kind']

type ProjectWindowsRuntimeSettingProps = {
  project: Project | null
  settings: Pick<GlobalSettings, 'localWindowsRuntimeDefault'>
  isLocalWindowsProject: boolean
  wslAvailable: boolean
  wslDistros: string[]
  wslCapabilitiesLoading: boolean
  runtimeSessionSummary?: ProjectRuntimeSessionSummary
  updateProject: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
}

export function ProjectWindowsRuntimeSetting({
  project,
  settings,
  isLocalWindowsProject,
  wslAvailable,
  wslDistros,
  wslCapabilitiesLoading,
  runtimeSessionSummary,
  updateProject
}: ProjectWindowsRuntimeSettingProps): React.JSX.Element | null {
  const t = useTranslate()
  const [pendingPreference, setPendingPreference] = useState<LocalWindowsRuntimePreference | null>(
    null
  )
  const retired = useWslRuntimeRetired()
  const hostsOn = useWslHostsSettingOn()

  if (!project || !isLocalWindowsProject) {
    return null
  }

  const preference = normalizeProjectRuntimePreference(project.localWindowsRuntimePreference)
  const selectedPreference = pendingPreference ?? preference
  const nextWslDistro = getNextProjectWslDistro(selectedPreference, settings, wslDistros)
  const resolution = resolveProjectExecutionRuntime({
    appPlatform: 'win32',
    projectId: project.id,
    projectRuntimePreference: preference,
    globalWindowsRuntimeDefault: settings.localWindowsRuntimeDefault,
    wslAvailable: wslCapabilitiesLoading ? undefined : wslAvailable,
    availableWslDistros: wslCapabilitiesLoading ? null : wslDistros
  })
  const isWslSelected = selectedPreference.kind === 'wsl'
  const distroOptions = getVisibleDistroOptions(selectedPreference, wslDistros)
  const runtimeSessionWarning = getRuntimeSessionWarning(runtimeSessionSummary, t)
  const hasRuntimeSessions = hasActiveRuntimeSessions(runtimeSessionSummary)
  const defaultRuntimeLabel = getDefaultRuntimeLabel(settings, t)
  const globalDefault = normalizeGlobalWindowsRuntimeDefault(settings.localWindowsRuntimeDefault)
  const choices = projectRuntimeChoices(preference, globalDefault, retired)
  const leavesWsl = (next: LocalWindowsRuntimePreference): boolean =>
    projectLeavesWslForGood(preference, next, globalDefault, retired)
  const commitRuntimePreference = async (
    nextPreference: LocalWindowsRuntimePreference
  ): Promise<void> => {
    setPendingPreference(null)
    const saved = await updateProject(project.id, {
      localWindowsRuntimePreference:
        nextPreference.kind === 'inherit-global' ? undefined : nextPreference
    })
    if (saved === false) {
      toast.error(t('sessionHistory.settings.saveError', 'Could not save. Try again.'))
    }
  }
  const requestRuntimePreference = (nextPreference: LocalWindowsRuntimePreference): void => {
    if (sameRuntimePreference(nextPreference, preference)) {
      setPendingPreference(null)
      return
    }
    if (hasRuntimeSessions || leavesWsl(nextPreference)) {
      setPendingPreference(nextPreference)
      return
    }
    void commitRuntimePreference(nextPreference)
  }
  const handleRuntimeChange = (value: ProjectRuntimeSegment): void => {
    if (value === 'inherit-global') {
      requestRuntimePreference({ kind: 'inherit-global' })
      return
    }
    if (value === 'windows-host') {
      requestRuntimePreference({ kind: 'windows-host' })
      return
    }
    if (nextWslDistro) {
      requestRuntimePreference({ kind: 'wsl', distro: nextWslDistro })
    }
  }
  const handleDistroChange = (distro: string): void => {
    // A project already on Git for Windows keeps it; only the terminals' distro changes.
    requestRuntimePreference(
      preference.kind === 'wsl' && preference.git
        ? { kind: 'wsl', distro, git: preference.git }
        : { kind: 'wsl', distro }
    )
  }

  return (
    <section className="space-y-3">
      <SettingsRow
        label={t(
          'auto.components.settings.ProjectWindowsRuntimeSetting.projectRuntime',
          'Project runtime'
        )}
        alignTop
        description={getProjectRuntimeDescription(resolution, t)}
        control={
          <div className="flex flex-col items-end gap-2">
            <SettingsSegmentedControl<ProjectRuntimeSegment>
              ariaLabel={t(
                'auto.components.settings.ProjectWindowsRuntimeSetting.projectRuntime',
                'Project runtime'
              )}
              value={selectedPreference.kind}
              onChange={handleRuntimeChange}
              options={[
                {
                  value: 'inherit-global' as const,
                  label: <span className="whitespace-nowrap">{defaultRuntimeLabel}</span>
                },
                {
                  value: 'windows-host' as const,
                  label: t(
                    'auto.components.settings.ProjectWindowsRuntimeSetting.windows',
                    'Windows'
                  )
                },
                {
                  value: 'wsl' as const,
                  label: t('auto.components.settings.ProjectWindowsRuntimeSetting.wsl', 'WSL'),
                  disabled: wslCapabilitiesLoading || !wslAvailable || !nextWslDistro
                }
              ].filter((option) => choices.has(option.value))}
            />
            {isWslSelected ? (
              <Select
                value={selectedPreference.kind === 'wsl' ? selectedPreference.distro : ''}
                onValueChange={handleDistroChange}
                disabled={wslCapabilitiesLoading || !wslAvailable}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={t('auto.components.RunTargetCombobox.wslDistro', 'WSL distro')}
                  className="w-full min-w-52"
                >
                  <SelectValue
                    placeholder={t(
                      'auto.components.settings.ProjectWindowsRuntimeSetting.selectDistro',
                      'Select distro'
                    )}
                  />
                </SelectTrigger>
                <SelectContent>
                  {distroOptions.map((distro) => (
                    <SelectItem key={distro} value={distro}>
                      {distro}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </div>
        }
      />
      {choices.has('wsl') ? null : (
        <p className="text-xs text-muted-foreground">{wslRuntimeRetiredHint(t, hostsOn)}</p>
      )}
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.ProjectWindowsRuntimeSetting.runtimeChangeHelp',
          'Applies to new terminals, agent checks and skill discovery. Existing terminals keep their runtime.'
        )}
      </p>
      {runtimeSessionWarning ? (
        <p className="text-xs text-muted-foreground">{runtimeSessionWarning}</p>
      ) : null}
      {pendingPreference ? (
        <RuntimeChangeConfirm
          message={
            leavesWsl(pendingPreference)
              ? wslRuntimeLeaveCopy('project', t, hostsOn)
              : t(
                  'auto.components.settings.ProjectWindowsRuntimeSetting.pendingRuntimeChange',
                  'Runtime change pending. New project work will use the selected runtime after you apply.'
                )
          }
          onApply={() => void commitRuntimePreference(pendingPreference)}
          onCancel={() => setPendingPreference(null)}
        />
      ) : null}
    </section>
  )
}

function sameRuntimePreference(
  left: LocalWindowsRuntimePreference,
  right: LocalWindowsRuntimePreference
): boolean {
  if (left.kind !== right.kind) {
    return false
  }
  return left.kind !== 'wsl' || left.distro === (right.kind === 'wsl' ? right.distro : null)
}

function getNextProjectWslDistro(
  preference: LocalWindowsRuntimePreference,
  settings: Pick<GlobalSettings, 'localWindowsRuntimeDefault'>,
  wslDistros: readonly string[]
): string | null {
  if (preference.kind === 'wsl') {
    return preference.distro
  }
  const globalDistro =
    settings.localWindowsRuntimeDefault.kind === 'wsl'
      ? settings.localWindowsRuntimeDefault.distro
      : null
  if (globalDistro?.trim()) {
    return globalDistro.trim()
  }
  return wslDistros.find((distro) => distro.trim().length > 0) ?? null
}

function getVisibleDistroOptions(
  preference: LocalWindowsRuntimePreference,
  wslDistros: readonly string[]
): string[] {
  const options = [...wslDistros]
  if (preference.kind === 'wsl' && !options.includes(preference.distro)) {
    return [preference.distro, ...options]
  }
  return options
}

function getDefaultRuntimeLabel(
  settings: Pick<GlobalSettings, 'localWindowsRuntimeDefault'>,
  t: Translate = translate
): string {
  const runtimeLabel =
    settings.localWindowsRuntimeDefault.kind === 'wsl'
      ? t('auto.components.settings.ProjectWindowsRuntimeSetting.wsl', 'WSL')
      : t('auto.components.settings.ProjectWindowsRuntimeSetting.windows', 'Windows')

  return t(
    'auto.components.settings.ProjectWindowsRuntimeSetting.defaultRuntime',
    'Default ({{value0}})',
    { value0: runtimeLabel }
  )
}

function getProjectRuntimeDescription(
  resolution: ReturnType<typeof resolveProjectExecutionRuntime>,
  t: Translate = translate
): string {
  if (resolution.status === 'repair-required') {
    return projectRuntimeRepairSentence(resolution.repair, translate)
  }

  if (resolution.runtime.kind === 'wsl') {
    return resolution.runtime.reason === 'global-default'
      ? t(
          'auto.components.settings.ProjectWindowsRuntimeSetting.inheritedWsl',
          'No project override. General settings select {{value0}} via WSL.',
          { value0: resolution.runtime.distro }
        )
      : t(
          'auto.components.settings.ProjectWindowsRuntimeSetting.projectWsl',
          'This project runs in {{value0}} via WSL.',
          { value0: resolution.runtime.distro }
        )
  }

  return resolution.runtime.reason === 'global-default'
    ? t(
        'auto.components.settings.ProjectWindowsRuntimeSetting.inheritedWindows',
        'No project override. General settings select Windows.'
      )
    : t(
        'auto.components.settings.ProjectWindowsRuntimeSetting.projectWindows',
        'This project runs on Windows.'
      )
}
