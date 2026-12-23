import type React from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { BotToolProblem } from '../../../../../shared/bot-tools'
import type { McpServerView } from '@/runtime/mcp-servers/mcp-servers-client'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { mcpServerStatus } from './mcp-server-words'
import { McpStatusLine } from './McpServerRows'

export function ConnectionCheckRow({
  server,
  hostName,
  problem,
  checked,
  checking,
  onCheck
}: {
  server: McpServerView
  hostName: string
  problem: BotToolProblem | undefined
  checked: boolean
  checking: boolean
  onCheck: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const status = mcpServerStatus(server, problem, hostName, t)
  return (
    <SettingsGroup>
      <div data-settings-row="" className="flex min-h-12 items-center gap-3 py-2">
        <span className="min-w-0 flex-1 text-sm">
          {checking ? (
            <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              {t('settings.mcpServers.checkingConnection', 'Checking connection…')}
            </span>
          ) : status ? (
            <McpStatusLine line={null} status={status} />
          ) : checked ? (
            <span className="text-xs text-muted-foreground">
              {t('settings.mcpServers.status.ready', 'Connection verified')}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">
              {t('settings.mcpServers.status.notChecked', 'Not checked yet')}
            </span>
          )}
        </span>
        <Button variant="outline" size="sm" disabled={checking} onClick={onCheck}>
          <RefreshCw className={checking ? 'animate-spin' : undefined} />
          {t('settings.mcpServers.checkConnection', 'Check connection')}
        </Button>
      </div>
    </SettingsGroup>
  )
}
