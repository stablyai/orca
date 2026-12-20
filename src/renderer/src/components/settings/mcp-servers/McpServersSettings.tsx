// Settings › MCP servers on the picked host: its list, or one server's page. A host that doesn't serve
// MCP servers (an older Orca, or one with them off) or is offline says so instead.
import { SettingsSubpageHeading } from '@/components/settings/navigation/SettingsBackButton'
import React, { useCallback } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useSettingsHostLabel } from '../host-scope/use-host-setting'
import type { McpServerSubPage } from './mcp-server-sub-page'
import { McpServersPane } from './McpServersPane'
import { McpServerPage } from './McpServerPage'
import { useMcpCapabilityStatus } from './use-mcp-capability-status'

export function McpServersSettings({
  target,
  subPage,
  onSubPage,
  onOpenServer
}: {
  target: RuntimeClientTarget
  subPage: McpServerSubPage | null
  onSubPage: (page: McpServerSubPage | null) => void
  onOpenServer: (page: McpServerSubPage) => void
}): React.JSX.Element {
  const t = useTranslate()
  const hostName = useSettingsHostLabel(target)
  const { status: support, retry } = useMcpCapabilityStatus(target)
  const subPageId = subPage?.id ?? null
  const host = target.kind === 'environment' ? target.environmentId : null
  const onTitle = useCallback(
    (title: string) => {
      if (subPageId) {
        onSubPage({ id: subPageId, title, host })
      }
    },
    [onSubPage, subPageId, host]
  )
  const back = useCallback(() => onSubPage(null), [onSubPage])

  const heading = subPage ? (
    <SettingsSubpageHeading
      title={subPage.title}
      label={t('settings.mcpServers.backToList', 'Back to MCP servers')}
      onBack={back}
    />
  ) : null
  if (support === 'checking') {
    return (
      <>
        {heading}
        <div className="flex items-center gap-2 px-1 text-sm text-muted-foreground" role="status">
          <Loader2 className="size-4 animate-spin" />
          <span>{t('settings.mcpServers.loading', 'Reading MCP servers…')}</span>
        </div>
      </>
    )
  }
  if (support === 'unreachable') {
    return (
      <div className="space-y-3 px-1" role="status">
        {heading}
        <p className="text-sm text-muted-foreground">
          {t(
            'settings.mcpServers.unreachable',
            'Can’t reach {{host}}. Check that it’s online and connected, then try again.',
            { host: hostName }
          )}
        </p>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={retry}>
            <RefreshCw />
            {t('settings.mcpServers.retry', 'Retry')}
          </Button>
        </div>
      </div>
    )
  }
  if (support !== 'supported') {
    return (
      <div className="space-y-3 px-1" role="status">
        {heading}
        <p className="text-sm text-muted-foreground">
          {t('settings.mcpServers.unsupported', 'MCP servers aren’t available on {{host}}.', {
            host: hostName
          })}
        </p>
      </div>
    )
  }
  return subPage ? (
    <McpServerPage
      key={subPage.id}
      target={target}
      hostName={hostName}
      serverId={subPage.id}
      enterKey={subPage.enterKey === true}
      onTitle={onTitle}
      onBack={back}
    />
  ) : (
    <McpServersPane
      target={target}
      hostName={hostName}
      onOpenServer={(id, title, intent) =>
        onOpenServer({ id, title, host, ...(intent?.enterKey ? { enterKey: true } : {}) })
      }
    />
  )
}
