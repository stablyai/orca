// Settings › MCP servers: host-wide default for giving every bot on this host access to its MCP servers.
import React, { useState } from 'react'
import { toast } from 'sonner'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { botToolErrorMessage } from '@/components/bots/tools/bot-tools-client'
import { setMcpUseInAllBots } from '@/runtime/mcp-servers/mcp-servers-client'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'

export function McpUseInAllBotsGroup({
  target,
  hostName,
  enabled
}: {
  target: RuntimeClientTarget
  hostName: string
  enabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [pending, setPending] = useState<boolean | null>(null)
  const onChange = (next: boolean): void => {
    setPending(next)
    void setMcpUseInAllBots(target, next)
      .catch((error: unknown) => toast.error(botToolErrorMessage(error)))
      .finally(() => setPending(null))
  }
  return (
    <SettingsGroup>
      <SettingsSwitchRow
        label={t('settings.mcpServers.useInAllBots', 'Use in all bots')}
        description={t(
          'settings.mcpServers.useInAllBotsDescription',
          'Turn on Your MCP servers for every bot on {{host}} by default, including new bots. You can still override this per bot.',
          { host: hostName }
        )}
        checked={pending ?? enabled}
        disabled={pending !== null}
        onChange={onChange}
      />
    </SettingsGroup>
  )
}
