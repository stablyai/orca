import { useEffect, useMemo, useState } from 'react'
import type { AgentLaunchSettingsSource } from '#shared/agent-launch/choices/agent-launch-settings'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getAgentCatalog, getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import {
  readHostAgentStartupSettings,
  type AgentLaunchSettingsOwner
} from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { SettingsGroupDisclosure } from '../../section-layout/SettingsGroupDisclosure'
import { browserOnlyAgentValues, type BrowserOnlyAgentValues } from './browser-only-agent-values'

/** Read-only: these values stay in the browser, and are neither sent to the host nor removed. */
export function BrowserOnlyAgentValuesNotice({
  owner,
  settings,
  hostRevision
}: {
  owner: AgentLaunchSettingsOwner
  settings: GlobalSettings
  /** Changes whenever the host's launch settings were read or saved. */
  hostRevision: unknown
}): React.JSX.Element | null {
  const t = useTranslate()
  const agents = useMemo(() => getAgentCatalog().map((agent) => agent.id), [])
  const held = useMemo(() => browserOnlyAgentValues(agents, settings, null), [agents, settings])
  const [values, setValues] = useState<BrowserOnlyAgentValues[]>([])
  useEffect(() => {
    if (held.length === 0) {
      return
    }
    const controller = new AbortController()
    void readHostAgentStartupSettings(owner, controller.signal)
      .then((host: AgentLaunchSettingsSource | null) => {
        if (host && !controller.signal.aborted) {
          setValues(browserOnlyAgentValues(agents, settings, host))
        }
      })
      .catch(() => {})
    return () => controller.abort()
  }, [agents, held, hostRevision, owner, settings])
  if (held.length === 0 || values.length === 0) {
    return null
  }
  return (
    <SettingsGroup>
      <SettingsGroupDisclosure
        label={t('settings.agents.browserOnlyTitle', 'Values saved only in this browser')}
        summary={t(
          'settings.agents.browserOnlySummary',
          'Agents now use the server’s settings, so these don’t apply. Copy any you still need into the agent’s settings above.'
        )}
      >
        <dl className="space-y-3 pb-4 text-xs">
          {values.map(({ agent, command, args, env }) => (
            <div key={agent} className="space-y-1">
              <dt className="font-medium text-foreground">{getAgentLabel(agent)}</dt>
              {[command, args, ...env.map(([name, value]) => `${name}=${value}`)]
                .filter((line) => line)
                .map((line) => (
                  <dd key={line} className="font-mono break-all text-muted-foreground select-text">
                    {line}
                  </dd>
                ))}
            </div>
          ))}
        </dl>
      </SettingsGroupDisclosure>
    </SettingsGroup>
  )
}
