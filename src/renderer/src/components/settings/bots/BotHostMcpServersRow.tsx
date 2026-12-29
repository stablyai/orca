// Bot settings › Tools: whether the bot's sessions also take its host's MCP servers (Settings › MCP
// servers), above the tools only it has. Shown only by a host that serves them.
import React, { useState } from 'react'
import { Plug } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { botToolErrorMessage } from '@/components/bots/tools/bot-tools-client'
import { changed } from '@/lib/bots/settings/bot-tools-revision'
import type { Bot } from '#shared/bot-types'
import {
  nextBotHostMcpOverride,
  resolveBotHostMcpUiState,
  type BotHostMcpSource
} from '#shared/mcp-servers/bot-host-mcp-setting'
import { isMcpServerOnInWorkspace, normalizeMcpAgentId } from '#shared/mcp-servers/mcp-servers'
import type { McpServerList } from '@/runtime/mcp-servers/mcp-servers-client'
import { openMcpServersSettings } from '../navigation/open-mcp-servers-settings'
import { useMcpServers, useStableMcpTarget } from '../mcp-servers/use-mcp-servers'
import { mcpAgentLabel, mcpAgentProblemText, mcpServerTitle } from '../mcp-servers/mcp-server-words'

function HostServerNames({
  bot,
  list,
  workspaceKey
}: {
  bot: Bot
  list: McpServerList | null
  workspaceKey: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const agentId = normalizeMcpAgentId(bot.agent)
  const agentProblem = list?.agentProblems?.[agentId] ?? list?.agentProblems?.[bot.agent]

  if (agentProblem) {
    const problemText = mcpAgentProblemText(agentId, agentProblem, t)
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span
          aria-hidden
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            agentProblem.kind === 'blocked' ? 'bg-status-warning' : 'bg-muted-foreground/40'
          )}
        />
        <span className="truncate" title={problemText}>
          {problemText}
        </span>
      </span>
    )
  }

  if (!list) {
    return <span className="block truncate text-xs text-muted-foreground" />
  }

  // Servers enabled for this bot's agent and effective workspace (bound project repo or bot home folder).
  // When workspaceKey is absent (e.g. shared view or older host), avoid evaluating `later`-only eligibility.
  const agentAllowed = list.servers.filter((server) => !server.agentsOff.includes(agentId))
  const names =
    workspaceKey === null
      ? null
      : agentAllowed
          .filter((server) => isMcpServerOnInWorkspace(server.workspaces, workspaceKey))
          .map((server) => mcpServerTitle(server.name))

  let text: string
  if (list.servers.length === 0) {
    text = t('settings.bots.tools.hostMcpNone', 'None on this host yet')
  } else if (agentAllowed.length === 0) {
    text = t('settings.bots.tools.hostMcpOffForAgent', 'All host servers are off for {{agent}}', {
      agent: mcpAgentLabel(agentId)
    })
  } else if (names === null) {
    text = t(
      'settings.bots.tools.hostMcpHostDefault',
      'Uses this host’s MCP server workspace settings'
    )
  } else if (names.length > 0) {
    text = names.join(', ')
  } else {
    text = t(
      'settings.bots.tools.hostMcpWorkspaceOnly',
      'Host servers are limited to specific workspaces'
    )
  }

  return (
    <span className="block truncate text-xs text-muted-foreground" title={text}>
      {text}
    </span>
  )
}

export function BotHostMcpServersRow({
  bot,
  enabled,
  source,
  refreshing,
  workspaceKey
}: {
  bot: Bot
  enabled: boolean
  source?: BotHostMcpSource
  refreshing: boolean
  workspaceKey: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const target = useStableMcpTarget(botTarget(bot))
  const { list } = useMcpServers(target)
  const [saving, setSaving] = useState(false)
  const title = t('settings.bots.tools.hostMcp', 'Your MCP servers')
  const ui = resolveBotHostMcpUiState(enabled, source, list?.useInAllBots)
  const apply = (next: boolean | null): void => {
    setSaving(true)
    void callBotRpc(bot, 'bots.tools.setHostMcpServers', { botId: bot.id, enabled: next })
      .then(changed)
      .catch((error: unknown) => toast.error(botToolErrorMessage(error)))
      .finally(() => setSaving(false))
  }
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
        <Plug className="size-4 text-muted-foreground" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
          <span>{title}</span>
          {ui.statusKind === 'on-for-all-bots' ? (
            <Badge variant="compactMuted">
              {t('settings.bots.tools.hostMcpOnForAllBots', 'On for all bots')}
            </Badge>
          ) : null}
        </span>
        <HostServerNames bot={bot} list={list} workspaceKey={workspaceKey} />
        {ui.canResetToDefault ? (
          <span className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 text-xs text-muted-foreground">
            <span>
              {ui.statusKind === 'off-for-bot'
                ? t('settings.bots.tools.hostMcpOffForBot', 'Off for this bot')
                : t('settings.bots.tools.hostMcpOnForBot', 'On for this bot')}
            </span>
            <span aria-hidden>·</span>
            <button
              type="button"
              disabled={saving || refreshing}
              onClick={() => apply(nextBotHostMcpOverride({ kind: 'reset' }))}
              className="whitespace-nowrap text-foreground underline decoration-ring underline-offset-2 hover:decoration-foreground disabled:pointer-events-none"
            >
              {t('settings.bots.permissionReset', 'Reset to default')}
            </button>
          </span>
        ) : null}
      </span>
      <Button
        type="button"
        variant="link-muted"
        size="inlineText"
        className="shrink-0"
        onClick={() => openMcpServersSettings(target)}
      >
        {t('settings.bots.tools.hostMcpManage', 'Manage')}
      </Button>
      {refreshing ? (
        <span role="status" className="shrink-0 text-xs text-muted-foreground">
          {t('common.loading', 'Loading…')}
        </span>
      ) : null}
      <Switch
        className={refreshing ? 'hidden' : undefined}
        checked={ui.checked}
        disabled={saving || refreshing}
        pending={saving ? 'saving' : undefined}
        aria-label={title}
        onCheckedChange={(next) => apply(nextBotHostMcpOverride({ kind: 'toggle', next }))}
      />
    </div>
  )
}
