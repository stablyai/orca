import { SettingsBadge } from '@/components/settings/form-controls/SettingsFormControls'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  agentCliManualUpdate,
  type AgentCliManualUpdate,
  type AgentCliUpdate
} from '../../../../shared/agent-launch/installation/agent-cli-update'
import { compareAppVersions } from '../../../../shared/app-lifecycle/identity/app-version'

export type AgentCliVersionPillView = {
  installed: string
  /** Set while a newer release is out. */
  latest?: string
  /** How to apply an update Orca can't run. */
  manual?: AgentCliManualUpdate | null
}

/** The row's pill: the user's CLI read on the host, else Orca's chat runtime; null while neither is known. */
export function agentCliVersionPillView({
  cliVersion,
  managedVersion,
  update
}: {
  cliVersion: string | null | undefined
  managedVersion?: string | null
  update?: AgentCliUpdate | null
}): AgentCliVersionPillView | null {
  // Only the host's own read names the version; an update read earlier may predate the CLI that answered.
  const installed = cliVersion || null
  if (!installed) {
    return managedVersion ? { installed: managedVersion } : null
  }
  // An update for another binary (e.g. the stock CLI behind a Command override) or an older read never applies.
  if (
    !update ||
    update.installedVersion !== installed ||
    compareAppVersions(installed, update.latestVersion) >= 0
  ) {
    return { installed }
  }
  return { installed, latest: update.latestVersion, manual: agentCliManualUpdate(update) }
}

const withV = (version: string): string => (/^v/i.test(version) ? version : `v${version}`)

export function AgentCliVersionPill({
  installed,
  latest,
  manual
}: AgentCliVersionPillView): React.JSX.Element {
  const t = useTranslate()
  const text = latest ? `${withV(installed)} → ${withV(latest)}` : withV(installed)
  const label = latest
    ? t(
        'settings.agents.versionUpdateAvailable',
        'Version {{installed}} installed, {{latest}} available',
        { installed, latest }
      )
    : t('settings.agents.versionInstalled', 'Version {{installed}} installed', { installed })
  const pill = (
    <SettingsBadge tone="muted" className="-my-1 max-w-full shrink-0 font-mono">
      <span className="truncate" aria-hidden>
        {text}
      </span>
      <span className="sr-only">{label}</span>
    </SettingsBadge>
  )
  if (!manual) {
    return pill
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Focusable so keyboard users reach the manual update hint. */}
        <span
          tabIndex={0}
          className="flex min-w-0 rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {pill}
        </span>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        sideOffset={4}
        wrap="normal"
        className="max-w-[min(20rem,calc(100vw-1rem))] text-left"
      >
        {'url' in manual
          ? t('settings.agents.versionManualUrl', 'Update from {{url}}', { url: manual.url })
          : 'message' in manual
            ? manual.message
            : t('settings.agents.versionManualCommand', 'Update by running: {{command}}', {
                command: manual.command
              })}
      </TooltipContent>
    </Tooltip>
  )
}
