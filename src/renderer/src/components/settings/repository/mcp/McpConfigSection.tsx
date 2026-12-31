import { AlertCircle, FileCode2, LoaderCircle, Plus, RefreshCw } from 'lucide-react'
import { Button } from '../../../ui/button'
import { McpConfigFileRow } from './McpConfigFileRow'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import type { Repo } from '#shared/repository/repo-types'
import { useRepoMcpConfigs } from './use-repo-mcp-configs'
import type { LoadedMcpConfigInspection } from '../../../../runtime/mcp/configuration/mcp-config-inspection'
import { useTranslate, type Translate } from '@/i18n/use-translate'

type McpConfigSectionProps = {
  repo: Repo
}

export function McpConfigSection({ repo }: McpConfigSectionProps): React.JSX.Element {
  const {
    t,
    connectionId,
    configs,
    loading,
    loadConfigs,
    visibleConfigs,
    missingConfigs,
    inspectionUnavailable,
    inspectionUnavailableMessage,
    canCreateStarter,
    createConfirm,
    handleOpen,
    handleCreateStarter
  } = useRepoMcpConfigs(repo)
  return (
    <SettingsGroup
      title={t('auto.components.settings.McpConfigSection.283bebb198', 'MCP configs')}
      description={
        <>
          {t(
            'auto.components.settings.McpConfigSection.96f5609b04',
            'Inspect MCP server definitions that agents can use while working in this project.'
          )}
          {connectionId ? (
            <span className="block">
              {t(
                'auto.components.settings.McpConfigSection.6bac9ddfc6',
                'SSH repos are read through the remote filesystem. Starter creation is limited to the workspace root config.'
              )}
            </span>
          ) : null}
        </>
      }
      action={
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => void loadConfigs()}
            aria-label={t(
              'auto.components.settings.McpConfigSection.f34c152dc0',
              'Refresh MCP configs'
            )}
          >
            {loading ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
          </Button>
          {canCreateStarter ? (
            <Button
              variant={createConfirm ? 'default' : 'outline'}
              size="sm"
              className="gap-1.5"
              onClick={() => void handleCreateStarter()}
            >
              <Plus className="size-3.5" />
              {createConfirm
                ? t('auto.components.settings.McpConfigSection.0a5c1ead54', 'Create empty config')
                : t('auto.components.settings.McpConfigSection.82436439eb', 'Add MCP config')}
            </Button>
          ) : null}
        </div>
      }
    >
      {loading && !inspectionUnavailable && visibleConfigs.length === 0 ? (
        <div
          data-settings-row=""
          className="flex items-center gap-2 py-3 text-xs text-muted-foreground"
          role="status"
        >
          <LoaderCircle className="size-3.5 animate-spin" />
          <span>{t('common.loading', 'Loading…')}</span>
        </div>
      ) : (
        <>
          <div
            data-settings-row=""
            className="flex items-center justify-between py-3 text-xs text-muted-foreground"
          >
            <span>{formatMcpConfigSummary(configs, t)}</span>
            {loading ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
          </div>
          {visibleConfigs.length === 0 ? (
            <div
              data-settings-row=""
              className="flex items-start gap-2 py-3 text-xs text-muted-foreground"
            >
              {inspectionUnavailable ? (
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
              ) : (
                <FileCode2 className="mt-0.5 size-3.5 shrink-0" />
              )}
              {inspectionUnavailable ? (
                <span>{inspectionUnavailableMessage}</span>
              ) : (
                <span>
                  {t(
                    'auto.components.settings.McpConfigSection.b900cd6282',
                    'No MCP config found. Add an empty workspace config when you want this repo to define its own MCP servers.'
                  )}
                </span>
              )}
            </div>
          ) : (
            visibleConfigs.map((config) => (
              <McpConfigFileRow
                key={config.candidate.relativePath}
                config={config}
                onOpen={handleOpen}
              />
            ))
          )}

          {!inspectionUnavailable ? <McpMissingConfigList missingConfigs={missingConfigs} /> : null}
        </>
      )}
    </SettingsGroup>
  )
}

function McpMissingConfigList({
  missingConfigs
}: {
  missingConfigs: LoadedMcpConfigInspection[]
}): React.JSX.Element | null {
  const t = useTranslate()
  if (missingConfigs.length === 0) {
    return null
  }

  return (
    <div data-settings-row="" className="space-y-1.5 py-3">
      <p className="text-[11px] text-muted-foreground">
        {t('auto.components.settings.McpConfigSection.4d16a0d9ac', 'Checked')}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {missingConfigs.map((config) => (
          <span
            key={config.candidate.relativePath}
            className="rounded-md border border-border/50 bg-background/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
          >
            {config.candidate.relativePath}
          </span>
        ))}
      </div>
    </div>
  )
}

function formatMcpConfigSummary(configs: LoadedMcpConfigInspection[], t: Translate): string {
  const detected = configs.filter((config) => config.exists).length
  const count = configs.reduce((sum, config) => sum + config.servers.length, 0)
  return t(
    'auto.components.settings.McpConfigSection.detectedServers',
    '{{detected}} detected · {{count}} servers',
    { detected, count, defaultValue_one: '{{detected}} detected · {{count}} server' }
  )
}
