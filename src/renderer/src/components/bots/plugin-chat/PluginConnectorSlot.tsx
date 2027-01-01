import { useMemo } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { useTranslate } from '@/i18n/use-translate'
import { useBotConnectorPaged } from '@/lib/bots/settings/bot-connector-page'
import { usePluginFrameEntry } from '../../plugins/frames/use-plugin-frame-entry'
import { usablePluginFrameGuest } from '../../plugins/frames/plugin-frame-element'
import type { ConnectorPanelRequestRoute } from '../../plugins/frames/plugin-frame-host'
import { PluginDeclarativePanel } from '../../right-sidebar/plugin-panels/declarative/PluginDeclarativePanel'
import { BotConnectorSection } from '../connectors/bot-connector-people'

export function PluginConnectorSlot({
  requestHostId,
  pluginKey,
  contributionId,
  title
}: ConnectorPanelRequestRoute & { title: string }): React.JSX.Element | null {
  const t = useTranslate()
  const paged = useBotConnectorPaged()
  // The viewer runs only its locally approved UI module; only plugin.request crosses hosts.
  const { entry, markUnresponsive, remountGone } = usePluginFrameEntry(
    'panel',
    paged ? pluginKey : null,
    contributionId
  )
  const callerId =
    requestHostId === LOCAL_EXECUTION_HOST_ID && entry.status === 'ready'
      ? entry.callerId
      : undefined
  const route = useMemo(
    () => ({ requestHostId, pluginKey, contributionId, callerId }),
    [requestHostId, pluginKey, contributionId, callerId]
  )
  if (!paged || entry.status === 'loading') {
    return null
  }
  const guest = usablePluginFrameGuest(entry.status === 'ready' ? entry.guest : undefined)
  const frameKey =
    entry.status === 'ready' ? `connector:${pluginKey}/${contributionId}:${entry.revision}` : null
  return (
    <BotConnectorSection title={title}>
      {entry.status === 'ready' && entry.ui === 'components' && guest && frameKey ? (
        <PluginDeclarativePanel
          key={frameKey}
          tabKey={frameKey}
          panelId={contributionId}
          title={title}
          frameKey={frameKey}
          guest={guest}
          sessionToken={entry.sessionToken}
          onUnresponsive={markUnresponsive}
          onGuestGone={remountGone}
          connectorRequest={route}
        />
      ) : (
        <p className="text-xs leading-5 text-muted-foreground">
          {t(
            'auto.components.right.sidebar.PluginPanel.loadFailed',
            'The plugin panel could not be loaded.'
          )}
        </p>
      )}
    </BotConnectorSection>
  )
}
