// Settings > Agents: browse the ACP Registry and install its agents on the host in scope.

import { useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { ACP_REGISTRY_CATALOG_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-launch/custom-acp/acp-registry-agent-catalog'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { AcpRegistryAgentRow } from './AcpRegistryAgentRow'
import { useAcpRegistryCatalog } from './use-acp-registry-catalog'

export function AcpRegistryCatalogSetting({
  target
}: {
  target: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const remoteSupported = useRuntimeEnvironmentCapability(
    target.kind === 'environment' ? target.environmentId : null,
    ACP_REGISTRY_CATALOG_RUNTIME_CAPABILITY
  )
  const supported = target.kind === 'local' || remoteSupported
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const { catalog, error, loading, refresh, install, remove } = useAcpRegistryCatalog(
    target,
    open && supported
  )
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const agents = catalog?.agents ?? []
    return needle
      ? agents.filter((agent) =>
          [agent.name, agent.id, agent.description ?? '', ...(agent.authors ?? [])].some((text) =>
            text.toLowerCase().includes(needle)
          )
        )
      : agents
  }, [catalog, query])

  return (
    <SettingsGroup
      title={t('settings.agents.acpRegistry.title', 'ACP Registry')}
      description={t(
        'settings.agents.acpRegistry.description',
        'Agents published in the Agent Client Protocol registry. Installing one downloads its build to this host, checks its checksum, and adds it as a custom ACP agent for Chat.'
      )}
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!supported}
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open
            ? t('settings.agents.acpRegistry.hide', 'Hide')
            : t('settings.agents.acpRegistry.browse', 'Browse ACP registry')}
        </Button>
      }
    >
      {!supported ? (
        <div data-settings-row="" className="py-3 text-xs text-muted-foreground">
          {t(
            'settings.agents.acpRegistry.updateHost',
            'Update Orca on this server to browse the ACP registry here.'
          )}
        </div>
      ) : null}
      {open && supported ? (
        <>
          <div data-settings-row="" className="flex items-center gap-2 py-3">
            <Input
              value={query}
              placeholder={t('settings.agents.acpRegistry.search', 'Search agents')}
              aria-label={t('settings.agents.acpRegistry.search', 'Search agents')}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={loading}
              aria-label={t('settings.agents.acpRegistry.refresh', 'Refresh')}
              title={t('settings.agents.acpRegistry.refresh', 'Refresh')}
              onClick={() => void refresh()}
            >
              <RefreshCw className={loading ? 'animate-spin' : undefined} />
            </Button>
          </div>
          {catalog?.hostTarget ? (
            <div data-settings-row="" className="py-2 text-xs text-muted-foreground">
              {t('settings.agents.acpRegistry.hostTarget', 'Builds for this host: {{value0}}', {
                value0: catalog.hostTarget
              })}
            </div>
          ) : null}
          {error || catalog?.error ? (
            <div data-settings-row="" className="py-2 text-xs break-words text-destructive">
              {error ?? catalog?.error}
            </div>
          ) : null}
          {!catalog && loading ? (
            <div data-settings-row="" className="py-3 text-xs text-muted-foreground">
              {t('settings.agents.acpRegistry.loading', 'Reading the ACP registry…')}
            </div>
          ) : null}
          {catalog && shown.length === 0 ? (
            <div data-settings-row="" className="py-3 text-xs text-muted-foreground">
              {t('settings.agents.acpRegistry.empty', 'No agents match.')}
            </div>
          ) : null}
          {shown.map((agent) => (
            <AcpRegistryAgentRow
              key={agent.id}
              agent={agent}
              target={target}
              hostTarget={catalog?.hostTarget ?? null}
              onInstall={() => void install(agent.id)}
              onRemove={() => void remove(agent.id)}
            />
          ))}
        </>
      ) : null}
    </SettingsGroup>
  )
}
