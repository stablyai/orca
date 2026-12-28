import { useEffect, useId, useState } from 'react'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { SKILL_INSTALL_CAPABILITY } from '../../../../../shared/skills/capabilities/skill-install-capability'
import type { SkillInstallProviderId } from '../../../../../shared/skills/installation/skill-install-providers'
import {
  isWslHostRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { useWslHostsSettingOn } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { findWslHostForDistro } from '../../wsl-move/wsl-move-scope-rows'
import { SkillInstallHostBlockNotice } from './SkillInstallHostBlockNotice'
import type { SkillInstallHostBlock } from './use-skill-install-host-block'
import { SkillInstallAgentPicker } from './SkillInstallAgentPicker'
import { SkillInstallWorkspaceCombobox } from './SkillInstallWorkspaceCombobox'
import type { SkillInstallWorkspaceChoice } from './skill-install-workspace-choices'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { HostCombobox, type HostComboboxOption } from '../../host-picker/HostCombobox'

export function SkillInstallTargetFields(props: {
  environmentId: string
  onEnvironmentChange(value: string): void
  scope: 'global' | 'workspace'
  onScopeChange(value: 'global' | 'workspace'): void
  workspace: string
  onWorkspaceChange(value: string): void
  executionTarget: { kind: 'wsl'; distro: string } | null
  onExecutionTargetChange(value: { kind: 'wsl'; distro: string } | null): void
  runtimeEnvironments: readonly PublicKnownRuntimeEnvironment[]
  runtimeStatus: ReadonlyMap<string, { status: { capabilities?: string[] } | null }>
  hostBlock: SkillInstallHostBlock | null
  onLeave(): void
  workspaceChoices: readonly SkillInstallWorkspaceChoice[]
  requiredCapability?: string
  providers: ReadonlySet<SkillInstallProviderId>
  detectedAgents: readonly string[] | null
  onProvidersChange(next: Set<SkillInstallProviderId>): void
  busy?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [loadedWslDistros, setLoadedWslDistros] = useState<{
    environmentId: string
    distros: string[]
  } | null>(null)
  const fieldId = useId()
  const wslHostsOn = useWslHostsSettingOn()
  const isWslHost = props.runtimeEnvironments.some(
    (entry) => entry.id === props.environmentId && isWslHostRuntimeEnvironment(entry)
  )

  useEffect(() => {
    if (isWslHost) {
      return
    }
    let active = true
    const environmentId = props.environmentId
    void window.api.skills
      .listWslDistros(environmentId === 'local' ? undefined : environmentId)
      .then((distros) => {
        if (active) {
          setLoadedWslDistros({ environmentId, distros })
        }
      })
      .catch(() => {
        if (active) {
          setLoadedWslDistros({ environmentId, distros: [] })
        }
      })
    return () => {
      active = false
    }
  }, [props.environmentId, isWslHost])

  const wslDistros =
    loadedWslDistros?.environmentId === props.environmentId ? loadedWslDistros.distros : []

  const machineOptions = skillInstallMachineOptions(props, t)
  const changeEnvironment = (value: string): void => {
    props.onEnvironmentChange(value)
    props.onWorkspaceChange('')
    props.onExecutionTargetChange(null)
  }
  /** A distro with its own host is installed through that host, which then manages the skill. */
  const hostOfDistro = (distro: string): HostComboboxOption | undefined => {
    const host =
      wslHostsOn && props.environmentId === 'local'
        ? props.runtimeEnvironments.find((entry) => findWslHostForDistro([entry], distro))
        : undefined
    return machineOptions.find((option) => option.id === host?.id)
  }

  return (
    <>
      <section className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor={`${fieldId}-machine`}>
            {t('auto.components.skills.SkillInstallTargetFields.b8a0b706ad', 'Machine')}
          </Label>
          <HostCombobox
            id={`${fieldId}-machine`}
            value={props.environmentId}
            onChange={changeEnvironment}
            options={machineOptions}
            className="min-w-0"
            // Cancel goes to the chosen machine, so it must stay the one installing.
            disabled={props.busy}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${fieldId}-destination`}>
            {t('auto.components.skills.SkillInstallTargetFields.63cc9e31fe', 'Destination')}
          </Label>
          <Select
            value={props.scope}
            disabled={props.busy}
            onValueChange={(value) => props.onScopeChange(value as 'global' | 'workspace')}
          >
            <SelectTrigger id={`${fieldId}-destination`} className="w-full min-w-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="global">
                {t('auto.components.skills.SkillInstallTargetFields.c779621aa0', 'Global skills')}
              </SelectItem>
              <SelectItem value="workspace">
                {t('auto.components.skills.SkillInstallTargetFields.a4dfd33095', 'One workspace')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      </section>
      {props.hostBlock ? (
        <SkillInstallHostBlockNotice
          block={props.hostBlock}
          busy={props.busy === true}
          onLeave={props.onLeave}
        />
      ) : null}

      {props.scope === 'global' && wslDistros.length > 0 ? (
        <section className="space-y-2">
          <Label htmlFor={`${fieldId}-execution`}>
            {t(
              'auto.components.skills.SkillInstallTargetFields.cb47652227',
              'Execution environment'
            )}
          </Label>
          <Select
            value={props.executionTarget?.distro ?? 'host'}
            disabled={props.busy}
            onValueChange={(value) => {
              const host = hostOfDistro(value)
              if (host) {
                changeEnvironment(host.id)
              } else {
                props.onExecutionTargetChange(
                  value === 'host' ? null : { kind: 'wsl', distro: value }
                )
              }
            }}
          >
            <SelectTrigger id={`${fieldId}-execution`} className="w-full min-w-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="host">
                {t(
                  'auto.components.skills.SkillInstallTargetFields.e5b0d15e64',
                  'Host operating system'
                )}
              </SelectItem>
              {wslDistros.map((distro) => {
                const host = hostOfDistro(distro)
                return host ? (
                  <SelectItem key={distro} value={distro} disabled={host.disabled}>
                    {t(
                      'auto.components.skills.SkillInstallTargetFields.wslHost',
                      '{{distro}} host',
                      { distro }
                    )}{' '}
                    {host.detail}
                  </SelectItem>
                ) : (
                  <SelectItem key={distro} value={distro}>
                    {t('auto.components.skills.SkillInstallTargetFields.0c10a406fb', 'WSL ·')}{' '}
                    {distro}
                  </SelectItem>
                )
              })}
            </SelectContent>
          </Select>
        </section>
      ) : null}

      {props.scope === 'workspace' ? (
        <section className="space-y-2">
          <Label htmlFor={`${fieldId}-workspace`}>
            {t('auto.components.skills.SkillInstallTargetFields.0e5b43a9e3', 'Workspace')}
          </Label>
          <SkillInstallWorkspaceCombobox
            id={`${fieldId}-workspace`}
            value={props.workspace}
            onValueChange={props.onWorkspaceChange}
            choices={props.workspaceChoices}
            disabled={props.busy}
          />
          {props.workspaceChoices.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.skills.SkillInstallTargetFields.8e6a972229',
                'No workspaces are known on this machine.'
              )}
            </p>
          ) : null}
        </section>
      ) : null}

      <SkillInstallAgentPicker
        id={`${fieldId}-agents`}
        scope={props.scope}
        selected={props.providers}
        detectedAgents={props.detectedAgents}
        busy={props.busy === true}
        onChange={props.onProvidersChange}
      />
    </>
  )
}

function skillInstallMachineOptions(
  props: {
    runtimeEnvironments: readonly { id: string; name: string }[]
    runtimeStatus: ReadonlyMap<string, { status: { capabilities?: string[] } | null }>
    requiredCapability?: string
  },
  t: Translate = translate
): HostComboboxOption[] {
  const local: HostComboboxOption = {
    id: 'local',
    label: t('auto.components.skills.SkillInstallTargetFields.8562dd1e6e', 'This computer')
  }
  const environments = props.runtimeEnvironments.map((environment): HostComboboxOption => {
    const status = props.runtimeStatus.get(environment.id)?.status
    const unsupported =
      status !== null &&
      status !== undefined &&
      status.capabilities?.includes(props.requiredCapability ?? SKILL_INSTALL_CAPABILITY) !== true
    return {
      id: environment.id,
      label: environment.name,
      disabled: unsupported,
      detail: unsupported
        ? t('auto.components.skills.SkillInstallTargetFields.0785d0a503', '— update required')
        : undefined
    }
  })
  return [local, ...environments]
}
