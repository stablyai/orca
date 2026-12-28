import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../shared/orca-profiles/orca-cloud-team-policy'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  applyAgentPermissionOverrides,
  PERMISSION_CHOICE_AGENTS
} from '../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { savePairedWebAgentLaunchSettings } from '@/runtime/agent-launch-settings/paired-web-agent-launch-settings'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'

export function YoloPermissionsControl({
  yoloPermissions,
  onYoloPermissionsChange
}: {
  yoloPermissions: boolean
  onYoloPermissionsChange?: (enabled: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const switchId = useId()
  const fullAccessBlocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.agentFullAccess)
  const overrides = useAppStoreKey('settings', (settings) => settings?.agentPermissionOverrides)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  const fullAccessAgents = PERMISSION_CHOICE_AGENTS.filter(
    (agent) => overrides?.[agent] === 'full-access'
  )
  const handleUseOwnSettings = async (agent: TuiAgent): Promise<void> => {
    setSaving(true)
    setError(false)
    try {
      if (await savePairedWebAgentLaunchSettings({ type: 'permission', agent, choice: 'own' })) {
        return
      }
      const { settings, updateSettingsOrThrow } = useAppStore.getState()
      if (!settings) {
        throw new Error('Settings unavailable')
      }
      await updateSettingsOrThrow(applyAgentPermissionOverrides(settings, [agent], 'own'))
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }

  const showOverrideWarning = !yoloPermissions && !fullAccessBlocked && fullAccessAgents.length > 0

  return (
    <div className="shrink-0 border-t border-border pt-4">
      <div className="flex items-center justify-between gap-6">
        <label htmlFor={switchId} className="min-w-0 cursor-pointer space-y-0.5">
          <span className="block text-sm font-medium text-foreground">
            {t('auto.components.onboarding.AgentStep.yoloModeLabel', 'Yolo mode')}
          </span>
          <span className="block text-xs text-muted-foreground">
            {fullAccessBlocked
              ? t(
                  'settings.agents.fullAccessTeamDisabled',
                  'Full access is turned off by your team. Agents set to it ask for approval instead.'
                )
              : t(
                  'auto.components.onboarding.AgentStep.yoloPermissionsDescription',
                  'Agents run commands and edit files without asking, and some also bypass their sandbox. Use only in projects you trust.'
                )}
          </span>
        </label>
        <Switch
          id={switchId}
          checked={yoloPermissions && !fullAccessBlocked}
          disabled={saving || fullAccessBlocked}
          onCheckedChange={(checked) => onYoloPermissionsChange?.(checked)}
        />
      </div>
      <Collapse open={showOverrideWarning}>
        <div className="pt-3">
          <div
            role="status"
            className="scrollbar-sleek max-h-48 space-y-3 overflow-y-auto rounded-lg border border-status-warning-border bg-status-warning-background px-4 py-3 text-xs text-foreground"
          >
            <p>
              {t(
                'components.onboarding.yoloPermissions.overrideDescription',
                'These agents can still run commands and edit files without asking. Their individual settings override Yolo mode.'
              )}
            </p>
            {fullAccessAgents.map((agent) => (
              <div key={agent} className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">
                  {t(
                    'components.onboarding.yoloPermissions.fullAccessOverride',
                    '{{agent}} still has full access',
                    { agent: getAgentLabel(agent) }
                  )}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={saving}
                  aria-label={t(
                    'components.onboarding.yoloPermissions.useAgentOwnSettings',
                    'Use {{agent}}’s own settings',
                    { agent: getAgentLabel(agent) }
                  )}
                  onClick={() => void handleUseOwnSettings(agent)}
                >
                  {t('components.onboarding.yoloPermissions.useOwnSettings', 'Use own settings')}
                </Button>
              </div>
            ))}
          </div>
        </div>
      </Collapse>
      <Collapse open={error}>
        <p role="alert" className="pt-3 text-xs text-destructive">
          {t(
            'components.onboarding.yoloPermissions.saveError',
            'Could not change permissions. Try again.'
          )}
        </p>
      </Collapse>
      <p className="mt-3 text-xs text-muted-foreground">
        {yoloPermissions
          ? t(
              'components.onboarding.yoloPermissions.overridePrecedence',
              'Individual agent permissions can override this switch.'
            )
          : t(
              'components.onboarding.yoloPermissions.ownSettingsDescription',
              'Off uses each agent’s own settings. Individual agent permissions can override this switch.'
            )}
      </p>
    </div>
  )
}
