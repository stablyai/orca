// The MCP servers screens' changes: each one asks first where the mocks do (an agent's own settings
// file, Move, Remove), shows the host's answer at once, and says it applies to new sessions with a
// Restart action once the host can count the terminals still on the old list.
import { useCallback, useRef, useState } from 'react'
import type { BotToolInput } from '../../../src/shared/bot-tools'
import { mcpMoveRemovesFrom, type McpFileAgent } from '../../../src/shared/mcp-servers/mcp-servers'
import { toolChangeErrorText } from '../bots/core/bot-failure-message'
import type { Translate } from '../i18n/mobile-i18n'
import { triggerError } from '../platform/haptics/haptics'
import { getUiIntlLocale } from '../i18n/ui-intl-locale'
import { formatList } from '../i18n/list-format'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isMcpFileAgent, MCP_AGENT_FILES, mcpAgentName, mcpServerTitle } from './mcp-server-words'
import {
  mcpServerAgentFilesAllow,
  mcpServerCopy,
  mcpServerMove,
  mcpServerRemove,
  mcpServerSetAgentEnabled,
  mcpServerSetSharedProcess,
  mcpServerSetUseInAllBots,
  mcpServerSetWorkspaces,
  mcpServerSignOut,
  mcpServerUpdate,
  type PhoneDiscoveredMcpServer,
  type PhoneMcpServer,
  type PhoneMcpServerList,
  type PhoneMcpWorkspaces
} from './mcp-server-operations'
import { showMcpAppliesToast, type McpToastAction } from './mcp-server-stale-toast'

export { mcpAgentName }

export type McpConfirm = {
  title: string
  message: string
  confirmLabel: string
  destructive?: boolean
  onConfirm: () => void
}

const WRITE = { failWhenDisconnected: true } as const

export function useMcpServerActions(args: {
  client: RpcClient | null
  list: PhoneMcpServerList | null
  applyServer: (server: PhoneMcpServer | null, removedId?: string) => void
  applyAgentFiles: (agentFiles: PhoneMcpServerList['agentFiles']) => void
  applyUseInAllBots: (useInAllBots: boolean) => void
  showToast: (message: string, action?: McpToastAction) => void
  t: Translate
}) {
  const { client, list, applyServer, applyAgentFiles, applyUseInAllBots, showToast, t } = args
  const [confirm, setConfirm] = useState<McpConfirm | null>(null)
  const [agentsBusy, setAgentsBusy] = useState(false)
  const agentsLocked = useRef(false)
  const [sharedBusy, setSharedBusy] = useState(false)
  const sharedLocked = useRef(false)
  const [useInAllBotsBusy, setUseInAllBotsBusy] = useState(false)
  const useInAllBotsLocked = useRef(false)

  const run = useCallback(
    async <T>(work: (client: RpcClient) => Promise<T>): Promise<T | null> => {
      if (!client) {
        return null
      }
      try {
        return await work(client)
      } catch (error) {
        triggerError()
        showToast(toolChangeErrorText(error))
        return null
      }
    },
    [client, showToast]
  )

  /** "Applies to new sessions", with Restart when idle terminals still run the old list. */
  const sayApplies = useCallback(
    () => showMcpAppliesToast({ client, run, showToast, t }),
    [client, run, showToast, t]
  )

  const change = useCallback(
    async (work: (client: RpcClient) => Promise<{ server: PhoneMcpServer }>) => {
      const answer = await run(work)
      if (answer) {
        applyServer(answer.server)
        void sayApplies()
      }
      return answer !== null
    },
    [run, applyServer, sayApplies]
  )

  const runAgentUpdates = useCallback(
    async (
      server: PhoneMcpServer,
      agents: readonly string[],
      enabled: boolean,
      allowFirst: readonly McpFileAgent[] = []
    ) => {
      if (!client || agentsLocked.current) {
        return
      }
      agentsLocked.current = true
      setAgentsBusy(true)
      let last: PhoneMcpServer | null = null
      try {
        for (const agent of allowFirst) {
          const allowed = mcpServerAgentFilesAllow.interpret(
            await mcpServerAgentFilesAllow.request(client, { agent, allowed: true }, WRITE)
          )
          applyAgentFiles(allowed.agentFiles)
        }
        for (const agent of agents) {
          last = mcpServerSetAgentEnabled.interpret(
            await mcpServerSetAgentEnabled.request(client, { id: server.id, agent, enabled }, WRITE)
          ).server
        }
      } catch (error) {
        showToast(toolChangeErrorText(error))
      } finally {
        agentsLocked.current = false
        setAgentsBusy(false)
        if (last) {
          applyServer(last)
          void sayApplies()
        }
      }
    },
    [applyAgentFiles, applyServer, client, sayApplies, showToast]
  )

  /** Turns agents on or off; a file-based agent Orca hasn't been let into asks first. */
  const setAgents = useCallback(
    (server: PhoneMcpServer, agents: readonly string[], enabled: boolean) => {
      if (agentsLocked.current || !client) {
        return
      }
      const asking = enabled
        ? agents.filter(isMcpFileAgent).filter((agent) => list?.agentFiles[agent] !== true)
        : []
      if (asking.length === 0) {
        void runAgentUpdates(server, agents, enabled)
        return
      }
      const names = asking.map(mcpAgentName)
      const one = asking.length === 1
      setConfirm({
        title: t('mcpServers.agentFileTitle', 'Turn on {{server}} for {{agent}}?', {
          server: mcpServerTitle(server),
          agent: formatList(t, names, getUiIntlLocale(), { type: 'conjunction' })
        }),
        message: one
          ? t(
              'mcpServers.agentFileMessage',
              'Orca will keep your MCP servers in {{agent}}’s settings file ({{file}}). Your own entries stay as they are.',
              { agent: names[0], file: MCP_AGENT_FILES[asking[0]] }
            )
          : t(
              'mcpServers.agentFilesMessage',
              'Orca will keep your MCP servers in their settings files. Your own entries stay as they are.'
            ),
        confirmLabel: t('mcpServers.allow', 'Allow'),
        onConfirm: () => void runAgentUpdates(server, agents, enabled, asking)
      })
    },
    [client, list, runAgentUpdates, t]
  )

  // Writes go one at a time in the order they were made; a tap's names the choice it edited
  // (`base`), so the host keeps what another client saved meanwhile. If an earlier write in the
  // same burst fails, later writes built on its draft stop instead of chaining onto a swallowed error.
  const workspaceWrites = useRef<{ tail: Promise<boolean>; pending: number }>({
    tail: Promise.resolve(true),
    pending: 0
  })
  const setWorkspaces = useCallback(
    (
      server: PhoneMcpServer,
      workspaces: PhoneMcpWorkspaces,
      base?: PhoneMcpWorkspaces
    ): Promise<void> => {
      const queue = workspaceWrites.current
      const prior = queue.pending === 0 ? Promise.resolve(true) : queue.tail
      queue.pending += 1
      const write = prior
        .then((prevOk): Promise<boolean> =>
          prevOk
            ? change(async (live) =>
                mcpServerSetWorkspaces.interpret(
                  await mcpServerSetWorkspaces.request(
                    live,
                    { id: server.id, workspaces, base },
                    WRITE
                  )
                )
              )
            : Promise.resolve(false)
        )
        .finally(() => {
          queue.pending -= 1
        })
      queue.tail = write
      return write.then(() => undefined)
    },
    [change]
  )

  const setShared = useCallback(
    (server: PhoneMcpServer, enabled: boolean) => {
      if (sharedLocked.current || !client) {
        return
      }
      sharedLocked.current = true
      setSharedBusy(true)
      void change(async (live) =>
        mcpServerSetSharedProcess.interpret(
          await mcpServerSetSharedProcess.request(live, { id: server.id, enabled }, WRITE)
        )
      ).finally(() => {
        sharedLocked.current = false
        setSharedBusy(false)
      })
    },
    [change, client]
  )

  const update = useCallback(
    (server: PhoneMcpServer, version: string, config: BotToolInput): Promise<boolean> =>
      change(async (live) =>
        mcpServerUpdate.interpret(
          await mcpServerUpdate.request(live, { id: server.id, version, config }, WRITE)
        )
      ),
    [change]
  )

  const signOut = useCallback(
    (server: PhoneMcpServer) =>
      void change(async (live) =>
        mcpServerSignOut.interpret(await mcpServerSignOut.request(live, { id: server.id }, WRITE))
      ),
    [change]
  )

  const remove = useCallback(
    (server: PhoneMcpServer, onRemoved: () => void) =>
      setConfirm({
        title: t('mcpServers.removeTitle', 'Remove {{name}}?', { name: mcpServerTitle(server) }),
        message: t(
          'mcpServers.removeMessageSavedData',
          'Sessions using it may lose access now. This can delete any saved headers, environment variables or sign-in for it. If so, you may need to re-enter them or sign in again to get that access back.'
        ),
        confirmLabel: t('mcpServers.remove', 'Remove'),
        destructive: true,
        onConfirm: () =>
          void run(async (live) => {
            mcpServerRemove.interpret(await mcpServerRemove.request(live, { id: server.id }, WRITE))
            onRemoved()
            applyServer(null, server.id)
            void sayApplies()
          })
      }),
    [run, applyServer, sayApplies, t]
  )

  const copy = useCallback(
    (entry: PhoneDiscoveredMcpServer) =>
      void change(async (live) =>
        mcpServerCopy.interpret(await mcpServerCopy.request(live, { key: entry.key }, WRITE))
      ),
    [change]
  )

  const move = useCallback(
    (entry: PhoneDiscoveredMcpServer) =>
      setConfirm({
        title: t('mcpServers.moveTitle', 'Move {{name}} to Orca?', { name: entry.name }),
        message: t(
          'mcpServers.moveMessage',
          'Orca uses a new or existing entry on this host’s MCP server list. It tries to remove eligible copies from the settings for {{agents}}. Before removing entries from a settings file, Orca backs up that file.',
          {
            agents: formatList(t, mcpMoveRemovesFrom(entry).map(mcpAgentName), getUiIntlLocale(), {
              type: 'conjunction'
            })
          }
        ),
        confirmLabel: t('mcpServers.move', 'Move'),
        onConfirm: () =>
          void change(async (live) =>
            mcpServerMove.interpret(
              await mcpServerMove.request(
                live,
                {
                  key: entry.key,
                  ...(entry.removesFrom ? { agents: entry.removesFrom } : {})
                },
                WRITE
              )
            )
          )
      }),
    [change, t]
  )

  const setUseInAllBots = useCallback(
    (enabled: boolean) => {
      if (!client || useInAllBotsLocked.current) {
        return
      }
      useInAllBotsLocked.current = true
      setUseInAllBotsBusy(true)
      void run(async (live) => {
        const answer = mcpServerSetUseInAllBots.interpret(
          await mcpServerSetUseInAllBots.request(live, { enabled }, WRITE)
        )
        applyUseInAllBots(answer.useInAllBots)
      }).finally(() => {
        useInAllBotsLocked.current = false
        setUseInAllBotsBusy(false)
      })
    },
    [applyUseInAllBots, client, run]
  )

  return {
    confirm,
    closeConfirm: () => setConfirm(null),
    agentsBusy,
    sharedBusy,
    useInAllBotsBusy,
    setAgents,
    setWorkspaces,
    setShared,
    setUseInAllBots,
    update,
    signOut,
    remove,
    copy,
    move
  }
}
