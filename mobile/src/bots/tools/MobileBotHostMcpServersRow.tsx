// Settings › Tools' first row: whether the bot's sessions also take its host's MCP servers, named
// under it. Shown only by a host that serves MCP servers (its tools read says so).
import { useEffect, useState } from 'react'
import { Server } from 'lucide-react-native'
import {
  nextBotHostMcpOverride,
  resolveBotHostMcpUiState,
  type BotHostMcpSource
} from '../../../../src/shared/mcp-servers/bot-host-mcp-setting'
import {
  isMcpServerOnInWorkspace,
  MCP_SERVERS_RUNTIME_CAPABILITY,
  normalizeMcpAgentId
} from '../../../../src/shared/mcp-servers/mcp-servers'
import { errorMessage } from '../../../../src/shared/errors/error-message'
import { MobileSwitch } from '../../components/controls/MobileSwitch'
import { ListRow } from '../../components/list/ListGroup'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { formatList } from '../../i18n/list-format'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { mcpServersListRead } from '../../mcp-servers/mcp-server-operations'
import { mcpServerTitle } from '../../mcp-servers/mcp-server-words'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useRouteRelaysCapability } from '../../worktree/execution-hosts/workspace-server-context'
import { botToolSetHostMcpServers } from './bot-tool-operations'

export function MobileBotHostMcpServersRow(props: {
  client: RpcClient | null
  botId: string
  agent: string
  workspaceKey: string | null
  enabled: boolean
  source?: BotHostMcpSource
  online: boolean
  onChanged: () => void | Promise<void>
  showToast: (message: string) => void
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const colors = useMobileColors()
  const relayed = useRouteRelaysCapability(MCP_SERVERS_RUNTIME_CAPABILITY)
  const { client, workspaceKey } = props
  const canonicalAgent = normalizeMcpAgentId(props.agent)
  const [loaded, setLoaded] = useState<{
    client: RpcClient
    agent: string
    workspaceKey: string | null
    names: string[]
    useInAllBots?: boolean
  } | null>(null)
  // The flip shows at once; the tools read after it confirms or puts it back.
  const [pending, setPending] = useState<boolean | null>(null)
  const matched =
    loaded &&
    loaded.client === client &&
    loaded.agent === canonicalAgent &&
    loaded.workspaceKey === workspaceKey
      ? loaded
      : null
  const names = matched ? matched.names : null
  const loadedForCurrent = names !== null
  useEffect(() => {
    // Skip when workspaceKey is unknown (shared view or older host) so we never show a `later`-only list.
    if (!relayed || !client || !props.online || workspaceKey === null || loadedForCurrent) {
      return undefined
    }
    let live = true
    void mcpServersListRead
      .request(client, {})
      .then((reply) => {
        const list = mcpServersListRead.interpret(reply)
        return {
          names: list.servers
            .filter(
              (server) =>
                !server.agentsOff.includes(canonicalAgent) &&
                isMcpServerOnInWorkspace(server.workspaces, workspaceKey)
            )
            .map(mcpServerTitle),
          useInAllBots: list.useInAllBots
        }
      })
      .then((read) => {
        if (live) {
          setLoaded({
            client,
            agent: canonicalAgent,
            workspaceKey,
            names: read.names,
            useInAllBots: read.useInAllBots
          })
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [relayed, client, props.online, canonicalAgent, workspaceKey, loadedForCurrent])
  if (!relayed) {
    return null
  }
  const label = t('bots.tools.hostMcpServers', 'Your MCP servers')
  const ui = resolveBotHostMcpUiState(props.enabled, props.source, matched?.useInAllBots)
  const set = (enabled: boolean) => {
    if (!client) {
      return
    }
    setPending(enabled)
    void botToolSetHostMcpServers
      .request(
        client,
        { botId: props.botId, enabled: nextBotHostMcpOverride({ kind: 'toggle', next: enabled }) },
        { failWhenDisconnected: true }
      )
      .then((reply) => botToolSetHostMcpServers.interpret(reply))
      .then(() => props.onChanged())
      .catch((caught: unknown) => props.showToast(errorMessage(caught)))
      .finally(() => setPending(null))
  }
  const sourceLabel =
    ui.statusKind === 'on-for-all-bots'
      ? t('bots.tools.hostMcpOnForAllBots', 'On for all bots')
      : ui.statusKind === 'off-for-bot'
        ? t('bots.tools.hostMcpOffForBot', 'Off for this bot')
        : ui.statusKind === 'on-for-bot'
          ? t('bots.tools.hostMcpOnForBot', 'On for this bot')
          : null
  const namesLabel =
    names === null
      ? null
      : names.length === 0
        ? t('bots.tools.none', 'None')
        : formatList(t, names, intlLocale, { type: 'unit', style: 'short' })
  const subtitle = [sourceLabel, namesLabel].filter(Boolean).join(' · ') || undefined
  return (
    <ListRow
      title={label}
      subtitle={subtitle}
      subtitleLines={1}
      leading={<Server size={17} color={colors.textMuted} />}
      accessory={
        <MobileSwitch
          value={pending ?? ui.checked}
          disabled={!props.online || pending !== null}
          accessibilityLabel={label}
          onValueChange={set}
        />
      }
    />
  )
}
