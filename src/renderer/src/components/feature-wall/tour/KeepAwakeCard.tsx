import type { JSX } from 'react'
import { Switch } from '@/components/ui/switch'
import {
  getAgentAwakeDescription,
  getAgentAwakeTitle
} from '../../settings/agents/behavior/agent-awake-copy'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import {
  computerAwakeSettingsForMode,
  normalizeComputerAwakeMode
} from '../../../../../shared/app-lifecycle/computer-awake-mode'

export function KeepAwakeCard(props: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): JSX.Element {
  const t = useTranslate()
  const blocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.keepAwake)
  const { settings, updateSettings } = props
  const enabled =
    !blocked &&
    normalizeComputerAwakeMode(
      settings.computerAwakeMode,
      settings.keepComputerAwakeWhileAgentsRun
    ) !== 'off'
  const title = getAgentAwakeTitle(t)
  return (
    <div className="rounded-xl border border-border bg-muted/20 p-4">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 shrink space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <div className="text-[15px] font-semibold leading-tight text-foreground">{title}</div>
            <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              {t('auto.components.feature.wall.KeepAwakeCard.209713d3c7', 'Optional')}
            </span>
          </div>
          <p className="text-[13px] leading-snug text-muted-foreground">
            {blocked
              ? t(
                  'settings.keepAwake.teamDisabled',
                  'Keep computer awake is turned off by your team.'
                )
              : getAgentAwakeDescription(undefined, t)}
          </p>
        </div>
        <Switch
          aria-label={title}
          checked={enabled}
          disabled={blocked}
          onCheckedChange={(checked) =>
            updateSettings(computerAwakeSettingsForMode(checked ? 'auto' : 'off'))
          }
        />
      </div>
    </div>
  )
}
