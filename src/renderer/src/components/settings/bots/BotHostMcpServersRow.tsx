// Bot settings › Tools: whether the bot's sessions also take its host's MCP servers (Settings › MCP
// servers), above the tools only it has. Shown only by a host that serves them.
import React, { useMemo, useState } from 'react'
import { Plug } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { botToolErrorMessage } from '@/components/bots/bot-tools-client'
import { changed } from '@/components/bots/bot-tools-revision'
import type { Bot } from '../../../../../shared/bot-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import {
  isMcpServerOnInWorkspace,
  normalizeMcpAgentId
} from '../../../../../shared/mcp-servers/mcp-servers'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { openMcpServersSettings } from '../navigation/open-mcp-servers-settings'
import { useMcpServers, useStableMcpTarget } from '../mcp-servers/use-mcp-servers'
import { mcpAgentLabel, mcpAgentProblemText, mcpServerTitle } from '../mcp-servers/mcp-server-words'

function useBotProjectMcpWorkspaceKey(bot: Bot): string | null {
  const projects = useAppStore((state) => state.projects)
  const repos = useAppStore((state) => state.repos)
  const projectHostSetups = useAppStore((state) => state.projectHostSetups)

  return useMemo(() => {
    if (!bot.projectId) {
      return null
    }
    const project = projects.find((entry) => entry.id === bot.projectId)
    if (!project) {
      return null
    }
    const hostId = bot.hostId ?? LOCAL_EXECUTION_HOST_ID
    const candidates = [
      ...(project.members
        ?.map((member) => member.repoId)
        .filter((id): id is string => Boolean(id)) ?? []),
      ...project.sourceRepoIds,
      ...projectHostSetups
        .filter((setup) => setup.projectId === project.id)
        .map((setup) => setup.repoId)
    ]
    for (const repoId of candidates) {
      const repo = repos.find(
        (entry) =>
          entry.id === repoId && getRepoExecutionHostId(entry) === hostId && !entry.connectionId
      )
      if (repo) {
        return repo.id
      }
    }
    return project.sourceRepoIds[0] ?? null
  }, [bot.hostId, bot.projectId, projectHostSetups, projects, repos])
}

function HostServerNames({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const target = useStableMcpTarget(botTarget(bot))
  const { list } = useMcpServers(target)
  const botHomeKey = bot.folderWorkspaceId ? folderWorkspaceKey(bot.folderWorkspaceId) : null
  const projectWorkspaceKey = useBotProjectMcpWorkspaceKey(bot)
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

  // Servers enabled for this bot's agent and matching its home folder, its bound project, or `later`.
  const agentAllowed = list.servers.filter((server) => !server.agentsOff.includes(agentId))
  const names = agentAllowed
    .filter((server) =>
      isMcpServerOnInWorkspace(server.workspaces, botHomeKey, projectWorkspaceKey)
    )
    .map((server) => mcpServerTitle(server.name))

  let text: string
  if (names.length > 0) {
    text = names.join(', ')
  } else if (list.servers.length === 0) {
    text = t('settings.bots.tools.hostMcpNone', 'None on this host yet')
  } else if (agentAllowed.length === 0) {
    text = t('settings.bots.tools.hostMcpOffForAgent', 'All host servers are off for {{agent}}', {
      agent: mcpAgentLabel(agentId)
    })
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
  enabled
}: {
  bot: Bot
  enabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const target = useStableMcpTarget(botTarget(bot))
  const [saving, setSaving] = useState(false)
  const title = t('settings.bots.tools.hostMcp', 'Your MCP servers')
  const set = (next: boolean): void => {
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
        <span className="block text-sm font-medium">{title}</span>
        <HostServerNames bot={bot} />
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
      <Switch
        checked={enabled}
        disabled={saving}
        pending={saving ? 'saving' : undefined}
        aria-label={title}
        onCheckedChange={set}
      />
    </div>
  )
}
