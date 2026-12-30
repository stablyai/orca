// Settings › MCP servers: host-wide default for giving every bot on this host access to its MCP servers.
import React, { useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  resolveHostMcpDefaultSwitch,
  type HostMcpDefaultSwitchState
} from '#shared/mcp-servers/bot-host-mcp-setting'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { botToolErrorMessage } from '@/components/bots/tools/bot-tools-client'
import { setMcpUseInAllBots } from '@/runtime/mcp-servers/mcp-servers-client'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'

export function McpUseInAllBotsGroup({
  target,
  hostName,
  enabled,
  onSaved
}: {
  target: RuntimeClientTarget
  hostName: string
  enabled: boolean
  onSaved?: (enabled: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const hostId = getRuntimeTargetHostId(target)
  const requestIdRef = useRef(0)
  const [switchState, setSwitchState] = useState<HostMcpDefaultSwitchState | null>(null)
  const { checked, disabled } = resolveHostMcpDefaultSwitch(switchState, hostId, enabled)

  const onChange = (next: boolean): void => {
    const requestId = ++requestIdRef.current
    setSwitchState({ hostId, saving: next, acknowledged: null })
    void setMcpUseInAllBots(target, next)
      .then((saved) => {
        if (!mountedRef.current || requestIdRef.current !== requestId) {
          return
        }
        // Apply immediately to the parent list when available, or hold acknowledged until refresh lands.
        onSaved?.(saved)
        setSwitchState(onSaved ? null : { hostId, saving: null, acknowledged: saved })
      })
      .catch((error: unknown) => {
        if (!mountedRef.current || requestIdRef.current !== requestId) {
          return
        }
        setSwitchState(null)
        toast.error(botToolErrorMessage(error))
      })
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
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
    </SettingsGroup>
  )
}
