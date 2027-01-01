// A host with no servers anywhere: Add a server, or, on another host, copy this computer's list.
// Copying adds each URL and command again on that host; saved values and sign-ins stay behind.
import React, { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { useLocalHostRename } from '@/runtime/hosts/display/saved-host-name'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { readMcpServerList } from '@/runtime/mcp-servers/mcp-servers-client'

const LOCAL: RuntimeClientTarget = { kind: 'local' }

export function McpEmptyHost({
  target,
  hostName,
  copying,
  refreshing,
  onAdd,
  onRefresh,
  onCopyFromLocal
}: {
  target: RuntimeClientTarget
  hostName: string
  copying: boolean
  refreshing: boolean
  onAdd: () => void
  onRefresh: () => void
  onCopyFromLocal: (localIds: readonly string[], localName: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const localName = useLocalHostRename() ?? translateLocalExecutionHostLabel(undefined, t)
  // Ids of this computer's own servers, when it has any and Settings shows another host.
  const [localIds, setLocalIds] = useState<string[]>([])
  const remote = target.kind === 'environment'
  useEffect(() => {
    if (!remote) {
      return
    }
    let live = true
    void readMcpServerList(LOCAL).then(
      (list) => {
        if (live) {
          setLocalIds(list.servers.filter((server) => !server.plugin).map((server) => server.id))
        }
      },
      // This computer without MCP servers on offers nothing to copy.
      () => undefined
    )
    return () => {
      live = false
    }
  }, [remote])

  const canCopy = remote && localIds.length > 0

  return (
    <div className="space-y-2 rounded-xl border border-dashed border-border px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <p className="min-w-0 flex-[1_1_12rem] text-sm text-muted-foreground">
          {t('settings.mcpServers.empty.title', 'No MCP servers on {{host}}', { host: hostName })}
        </p>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={copying || refreshing}
            aria-label={t('settings.mcpServers.refresh', 'Refresh')}
            onClick={onRefresh}
          >
            <RefreshCw className={refreshing ? 'size-3.5 animate-spin' : 'size-3.5'} />
          </Button>
          <Button variant="outline" size="sm" disabled={copying} onClick={onAdd}>
            {t('settings.mcpServers.addServer', 'Add a server')}
          </Button>
          {canCopy ? (
            <Button
              size="sm"
              className="max-w-full min-w-0 shrink"
              disabled={copying}
              onClick={() => onCopyFromLocal(localIds, localName)}
            >
              <span className="truncate">
                {copying
                  ? t('settings.mcpServers.empty.copying', 'Copying…')
                  : t('settings.mcpServers.empty.copyFrom', 'Copy from {{host}}', {
                      host: localName
                    })}
              </span>
            </Button>
          ) : null}
        </div>
      </div>
      {canCopy ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.mcpServers.empty.copyNote',
            'Copies addresses and commands from {{host}}. Saved keys and sign-ins aren’t copied.',
            { host: localName }
          )}
        </p>
      ) : null}
    </div>
  )
}
