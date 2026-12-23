import type React from 'react'
import { useEffect, useState } from 'react'
import { SettingsSwitchRow } from '@/components/settings/form-controls/SettingsFormControls'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboAgentSecretSwitch as Saved } from '../../../../shared/quibo/agent-secret-switch'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getAgentSecretSwitchRpc,
  setAgentSecretSwitchRpc
} from './quibo-agent-secret-switch-client'

/** Keeps credentials away from the organisation's agents. Remount it for another computer. */
export function QuiboAgentSecretSwitch({
  orgName,
  target,
  computer,
  onChanged
}: {
  orgName: string
  target: RuntimeClientTarget
  computer: string
  onChanged: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const [saved, setSaved] = useState<Saved | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let current = true
    void getAgentSecretSwitchRpc(
      environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
      orgName
    ).then((answer) => current && setSaved(answer))
    return () => {
      current = false
    }
  }, [environmentId, orgName])

  const change = async (enabled: boolean): Promise<void> => {
    setSaving(true)
    setSaved(await setAgentSecretSwitchRpc(target, orgName, enabled))
    setSaving(false)
    onChanged()
  }

  const enabled = saved?.status === 'ready' && saved.enabled
  const problem = (): string | null => {
    if (!saved || saved.status === 'ready') {
      return saved?.problem ?? null
    }
    if (saved.status === 'needs-update') {
      return saved.part === 'engine'
        ? t(
            'quibo.shell.agentSecrets.engineNeedsUpdate',
            'The Quibo Engine of {{organisation}} needs a newer version for this.',
            { organisation: orgName }
          )
        : t(
            'quibo.shell.agentSecrets.computerNeedsUpdate',
            'Quibo on {{computer}} needs a newer version for this.',
            { computer }
          )
    }
    return (
      saved.error || t('quibo.shell.agentSecrets.unread', 'Could not read or change this setting.')
    )
  }
  const message = problem()

  return (
    <div className="pt-4" data-testid="quibo-agent-secrets" aria-busy={saving || undefined}>
      <SettingsGroup title={t('quibo.shell.agentSecrets.group', 'Agents')}>
        <SettingsSwitchRow
          label={t('quibo.shell.agentSecrets.label', 'Keep credentials away from agents')}
          description={
            enabled
              ? t(
                  'quibo.shell.agentSecrets.on',
                  'On: new terminals and agents are not given tokens, keys, secrets or passwords from here, and agents on tickets also lose those of the shell profile. Quibo pushes and opens pull requests for them, only while it is open on {{computer}}. Ones already open keep what they started with.',
                  { computer }
                )
              : t(
                  'quibo.shell.agentSecrets.off',
                  'Off: agents receive these secrets. To turn it on, first save GITHUB_TOKEN here; Quibo tries it on every repository before it changes anything.'
                )
          }
          checked={enabled}
          disabled={saved?.status !== 'ready' || saving}
          onChange={(next) => void change(next)}
          note={
            message ? (
              <p role="alert" className="text-xs text-status-warning-text">
                {message}
              </p>
            ) : null
          }
        />
      </SettingsGroup>
    </div>
  )
}
