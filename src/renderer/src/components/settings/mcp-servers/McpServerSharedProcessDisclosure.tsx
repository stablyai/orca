// Command server's "Share one process across agents" disclosure row inside the Launch card.
import React, { useState } from 'react'
import { toast } from 'sonner'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { botToolErrorMessage } from '@/components/bots/tools/bot-tools-client'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  setMcpServerSharedProcess,
  type McpServerView
} from '@/runtime/mcp-servers/mcp-servers-client'
import { SettingsGroupDisclosure } from '../section-layout/SettingsGroupDisclosure'
import { mcpServerTitle } from './mcp-server-words'
import { showMcpServerChangeToast } from './mcp-server-change-toast'

export function McpServerSharedProcessDisclosure({
  target,
  server,
  readOnly
}: {
  target: RuntimeClientTarget
  server: McpServerView
  readOnly: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  return (
    <SettingsGroupDisclosure flush>
      <div data-settings-row="" className="flex items-center gap-4 py-2.5">
        <span className="min-w-0 flex-1">
          <span className="block text-sm">
            {t('settings.mcpServers.shared.title', 'Share one process across agents')}
          </span>
          <span className="block text-xs text-muted-foreground">
            {t(
              'settings.mcpServers.shared.line',
              'Uses less memory. The server runs outside the workspace folder.'
            )}
          </span>
        </span>
        <Switch
          checked={server.sharedProcess}
          disabled={readOnly || saving}
          pending={saving ? 'saving' : undefined}
          aria-label={t('settings.mcpServers.shared.title', 'Share one process across agents')}
          onCheckedChange={(enabled) => {
            setSaving(true)
            void setMcpServerSharedProcess(target, server.id, enabled)
              .then(
                () =>
                  showMcpServerChangeToast(
                    target,
                    enabled
                      ? t('settings.mcpServers.toast.sharedOn', '{{name}} shares one process', {
                          name: mcpServerTitle(server.name)
                        })
                      : t('settings.mcpServers.toast.sharedOff', '{{name}} runs once per session', {
                          name: mcpServerTitle(server.name)
                        })
                  ),
                (error: unknown) => toast.error(botToolErrorMessage(error))
              )
              .finally(() => setSaving(false))
          }}
        />
      </div>
    </SettingsGroupDisclosure>
  )
}
