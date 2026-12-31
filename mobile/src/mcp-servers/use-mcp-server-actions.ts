// The MCP servers screens' changes: each one asks first where the mocks do (an agent's own settings
// file, Move, Remove), shows the host's answer at once, and says it applies to new sessions with a
// Restart action once the host can count the terminals still on the old list.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BotToolInput } from '#shared/bot-tools'
import { mcpMoveRemovesFrom, type McpFileAgent } from '#shared/mcp-servers/mcp-servers'
import { toolChangeErrorText } from '../bots/core/bot-failure-message'
import { useOptimisticSwitches } from '../components/controls/use-optimistic-switches'
import type { Translate } from '../i18n/mobile-i18n'
import { triggerError } from '../platform/haptics/haptics'
import { getUiIntlLocale } from '../i18n/ui-intl-locale'
import { formatList } from '../i18n/list-format'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isMcpFileAgent, MCP_AGENT_FILES, mcpAgentName, mcpServerTitle } from './mcp-server-words'
import {
  isMcpMethodNotYet,
  mcpServerAgentFilesAllow,
  mcpServerCopy,
  mcpServerMove,
  mcpServerRemove,
  mcpServerSetAgentEnabled,
  mcpServerSetEnabled,
  mcpServerSetSharedProcess,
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

type McpConfirm = {
  title: string
  message: string
  confirmLabel: string
  cancelLabel?: string
  destructive?: boolean
  onConfirm: () => void
}

const WRITE = { failWhenDisconnected: true } as const
// How long a plain toast stays up.
const FAILURE_SHOWN_MS = 3_000

const enabledSwitch = (server: PhoneMcpServer) => JSON.stringify(['enabled', server.id])
const agentSwitch = (server: PhoneMcpServer, agent: string) => JSON.stringify([server.id, agent])
const sharedSwitch = (server: PhoneMcpServer) => JSON.stringify([server.id])

export function useMcpServerActions(args: {
  client: RpcClient | null
  list: PhoneMcpServerList | null
  applyServer: (server: PhoneMcpServer | null, removedId?: string) => void
  applyAgentFiles: (agentFiles: PhoneMcpServerList['agentFiles']) => void
  showToast: (message: string, action?: McpToastAction) => void
  showFailure: (message: string) => void
  t: Translate
}) {
  const { client, list, applyServer, applyAgentFiles, showToast, showFailure, t } = args
  const [confirm, setConfirm] = useState<McpConfirm | null>(null)
  const { valueOf, flip } = useOptimisticSwitches()

  // A burst of changes that fail alike, as when the connection drops, says so once.
  const failed = useRef({ text: '', at: 0 })
  const run = useCallback(
    async <T>(work: (client: RpcClient) => Promise<T>): Promise<T | null> => {
      if (!client) {
        return null
      }
      try {
        return await work(client)
      } catch (error) {
        const text = toolChangeErrorText(error)
        const again = failed.current.text === text && Date.now() - failed.current.at < 1_000
        failed.current = { text, at: Date.now() }
        if (!again) {
          triggerError()
          showFailure(text)
        }
        return null
      }
    },
    [client, showFailure]
  )

  /** "Applies to new sessions", with Restart when idle terminals still run the old list. */
  const sayApplies = useCallback(
    () => showMcpAppliesToast({ client, run, showToast, t }),
    [client, run, showToast, t]
  )

  const writes = useRef<{
    tail: Promise<unknown>
    out: number
    saved: boolean
    failureUntil: number
    say?: ReturnType<typeof setTimeout>
  }>({ tail: Promise.resolve(), out: 0, saved: false, failureUntil: 0 })
  useEffect(() => {
    const queue = writes.current
    return () => clearTimeout(queue.say)
  }, [])
  // One at a time: an answer is the whole server, so an older one landing last would undo a newer.
  const change = useCallback(
    (work: (client: RpcClient) => Promise<{ server: PhoneMcpServer }>): Promise<boolean> => {
      const queue = writes.current
      clearTimeout(queue.say)
      queue.out += 1
      const write = queue.tail.then(async () => {
        const answer = await run(work)
        queue.out -= 1
        if (answer) {
          queue.saved = true
          applyServer(answer.server)
        } else {
          queue.failureUntil = Date.now() + FAILURE_SHOWN_MS
        }
        // Several changes in a row say it once, after the last, and never over why one failed.
        if (queue.out === 0 && queue.saved) {
          queue.say = setTimeout(
            () => {
              queue.saved = false
              void sayApplies()
            },
            Math.max(queue.failureUntil - Date.now(), 0)
          )
        }
        return answer !== null
      })
      queue.tail = write.catch(() => {})
      return write
    },
    [run, applyServer, sayApplies]
  )

  const flipAgents = useCallback(
    (
      server: PhoneMcpServer,
      agents: readonly string[],
      enabled: boolean,
      allowFirst: readonly McpFileAgent[] = []
    ) => {
      for (const agent of agents) {
        flip(agentSwitch(server, agent), enabled, () =>
          change(async (live) => {
            const file = allowFirst.find((entry) => entry === agent)
            if (file) {
              const allowed = mcpServerAgentFilesAllow.interpret(
                await mcpServerAgentFilesAllow.request(live, { agent: file, allowed: true }, WRITE)
              )
              applyAgentFiles(allowed.agentFiles)
            }
            return mcpServerSetAgentEnabled.interpret(
              await mcpServerSetAgentEnabled.request(live, { id: server.id, agent, enabled }, WRITE)
            )
          })
        )
      }
    },
    [applyAgentFiles, change, flip]
  )

  /** Turns agents on or off; a file-based agent Orca hasn't been let into asks first. */
  const setAgents = useCallback(
    (server: PhoneMcpServer, agents: readonly string[], enabled: boolean) => {
      const asking = enabled
        ? agents.filter(isMcpFileAgent).filter((agent) => list?.agentFiles[agent] !== true)
        : []
      if (asking.length === 0) {
        flipAgents(server, agents, enabled)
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
        onConfirm: () => flipAgents(server, agents, enabled, asking)
      })
    },
    [flipAgents, list, t]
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

  const setEnabled = useCallback(
    (server: PhoneMcpServer, enabled: boolean) =>
      flip(enabledSwitch(server), enabled, () =>
        change(async (live) => {
          try {
            return mcpServerSetEnabled.interpret(
              await mcpServerSetEnabled.request(live, { id: server.id, enabled }, WRITE)
            )
          } catch (error) {
            if (isMcpMethodNotYet(error)) {
              throw new Error(
                t(
                  'mcpServers.updateHostForToggle',
                  'Update Orca on this computer to turn MCP servers on or off'
                )
              )
            }
            throw error
          }
        })
      ),
    [change, flip, t]
  )

  const setShared = useCallback(
    (server: PhoneMcpServer, enabled: boolean) =>
      flip(sharedSwitch(server), enabled, () =>
        change(async (live) =>
          mcpServerSetSharedProcess.interpret(
            await mcpServerSetSharedProcess.request(live, { id: server.id, enabled }, WRITE)
          )
        )
      ),
    [change, flip]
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

  return {
    confirm,
    ask: setConfirm,
    closeConfirm: () => setConfirm(null),
    /** What each switch shows: the last tap until the computer answers it. */
    enabledOn: (server: PhoneMcpServer) => valueOf(enabledSwitch(server), server.disabled !== true),
    agentOn: (server: PhoneMcpServer, agent: string) =>
      valueOf(agentSwitch(server, agent), !server.agentsOff.includes(agent)),
    sharedOn: (server: PhoneMcpServer) => valueOf(sharedSwitch(server), server.sharedProcess),
    setEnabled,
    setAgents,
    setWorkspaces,
    setShared,
    update,
    signOut,
    remove,
    copy,
    move
  }
}
