// A bot's tools as Settings › Tools shows them: the list, then the host's check of every server,
// which starts them, so it runs only while the page is open and stops when it closes. Connectors
// checks only its apps' URL servers, as the desktop's does. Needs you reads the list and the last
// check Connectors ran, as the desktop counts a check it already ran.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BotToolProblem } from '../../../../src/shared/bot-tools'
import { isBotAppTool } from '../../../../src/shared/bots/bot-connector-entries'
import { newMcpProblemsRequestId } from '../../../../src/shared/agent-session/view/agent-session-mcp-server-presentation'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  connectorReadCells,
  connectorReadKey,
  setConnectorRead,
  useConnectorRead,
  type ConnectorReadCell
} from '../connectors/phone-connector-reads'
import {
  botToolProblemsCancel,
  botToolProblemsRead,
  botToolsListRead,
  type PhoneOwnTool
} from './bot-tool-operations'

export type PhoneBotTools = {
  own: PhoneOwnTool[]
  inherited: { name: string; plugin?: true }[]
  /** Whether its sessions also take the host's MCP servers; absent from a host without MCP servers. */
  hostMcpServers?: boolean
}

type ToolProblems = Readonly<Record<string, BotToolProblem>>
type SharedTools = { own: readonly PhoneOwnTool[]; problems: ToolProblems }

/** The list and the last check, apart: a check can land before Needs you reads the list. */
/** `basis`: the settings the last check ran under; `listBasis`: the latest list's. A list naming
 *  other settings drops the problems, and problems checked under other settings never land. */
const toolsCells = connectorReadCells(
  (): ConnectorReadCell<{
    tools: SharedTools | null
    problems: ToolProblems
    basis?: string | null
    listBasis?: string | null
    listSequence?: number
  }> => ({
    value: { tools: null, problems: {} }
  })
)

let nextListSequence = 0

function shareTools(
  hostKey: string | undefined,
  botId: string,
  update: {
    own?: readonly PhoneOwnTool[]
    problems?: ToolProblems
    /** With `problems`: the settings they were checked under. With `own`: the list's. */
    basis?: string | null
    listSequence?: number
  }
) {
  if (!hostKey) {
    return
  }
  const cell = toolsCells(connectorReadKey(hostKey, 'tools', botId))
  const current = cell.value
  if (update.problems) {
    // A late check from a reader under older settings can't replace a newer list's status.
    if (update.basis != null && current.listBasis != null && update.basis !== current.listBasis) {
      return
    }
    setConnectorRead(cell, {
      ...current,
      tools: current.tools ? { own: current.tools.own, problems: update.problems } : null,
      problems: update.problems,
      basis: update.basis
    })
    return
  }
  if (
    update.listSequence !== undefined &&
    current.listSequence !== undefined &&
    update.listSequence < current.listSequence
  ) {
    return
  }
  const own = update.own ?? current.tools?.own
  const listBasis = update.basis === undefined ? current.listBasis : update.basis
  // The list names other settings than the last check ran under: its problems are old.
  const stale = current.basis !== undefined && listBasis !== current.basis
  const problems = stale ? {} : current.problems
  setConnectorRead(cell, {
    tools: own ? { own, problems } : null,
    problems,
    listBasis,
    listSequence: update.listSequence ?? current.listSequence,
    ...(stale ? {} : { basis: current.basis })
  })
}

/** The bot's tools and the last check a page ran, for Needs you; null until read. `enabled` false
 *  reads nothing, `again` (the route's reads) reads the list again. */
export function useSharedBotTools(
  client: RpcClient | null,
  hostKey: string,
  botId: string,
  enabled: boolean,
  again: number
): SharedTools | null {
  const shared = useConnectorRead(toolsCells(connectorReadKey(hostKey, 'tools', botId)))
  useEffect(() => {
    if (!client || !enabled) {
      return undefined
    }
    // An answer after the panel closed (Settings opened, where Connectors reads newer) is dropped.
    let live = true
    const listSequence = ++nextListSequence
    void botToolsListRead
      .request(client, { botId })
      .then((response) => {
        if (live) {
          const read = botToolsListRead.interpret(response)
          shareTools(hostKey, botId, {
            own: read.own ?? [],
            basis: read.checkBasis ?? null,
            listSequence
          })
        }
      })
      // Unread, Needs you keeps what it showed.
      .catch(() => {})
    return () => {
      live = false
    }
  }, [client, hostKey, botId, enabled, again])
  return shared.tools
}

/** A check answered under settings other than the tools' read: never shown, read again. */
class StaleCheck extends Error {}

export function useBotToolsPage(
  client: RpcClient | null,
  botId: string,
  scope: 'all' | 'apps' = 'all',
  /** The route's reads: each later one reads the tools again (the host's notices), keeping the check. */
  again?: number,
  /** Shares the list and its check with Needs you. */
  hostKey?: string
) {
  const t = useMobileTranslation()
  const [tools, setTools] = useState<PhoneBotTools | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** Null while the check runs. */
  const [problems, setProblems] = useState<Record<string, BotToolProblem> | null>(null)
  const check = useRef({ generation: 0, running: false, requestId: '' })
  // The settings the tools' read names (`list`) and the shown check ran under (`checked`):
  // a check under other settings is old, so it is never shown and the tools are checked again.
  const basis = useRef<{ list?: string | null; checked?: string | null }>({})
  const checkAfresh = useRef<(() => void) | null>(null)
  // A read answering after the page closed must not start a check nobody will stop.
  const mounted = useRef(false)

  const stopCheck = useCallback(() => {
    check.current.generation += 1
    if (check.current.running && client) {
      // Only this page's request lets go; another page's check of the bot keeps running.
      const { requestId } = check.current
      void botToolProblemsCancel.request(client, { botId, requestId }).catch(() => {})
    }
    check.current.running = false
  }, [client, botId])

  const runCheck = useCallback(
    (own: readonly PhoneOwnTool[]) => {
      stopCheck()
      // An app Orca signs in to is checked too (its name can be taken in the agent's config);
      // one whose saved key is missing is already known without a check.
      const checked =
        scope === 'all' ? own : own.filter((tool) => isBotAppTool(tool) && !tool.keyMissing)
      if (!client || checked.length === 0) {
        setProblems({})
        shareTools(hostKey, botId, { problems: {}, basis: basis.current.list })
        return
      }
      const gen = check.current.generation
      const requestId = newMcpProblemsRequestId()
      check.current = { ...check.current, running: true, requestId }
      basis.current.checked = basis.current.list
      setProblems(null)
      void botToolProblemsRead
        // The host polls the CLI's check for up to 30 s after starting it.
        .request(
          client,
          { botId, scope: scope === 'all' ? 'all' : 'remote', requestId },
          { timeoutMs: 120_000 }
        )
        .then((response) => {
          const answer = botToolProblemsRead.interpret(response)
          // Ran under settings the tools' read didn't (a change in between): read both again.
          const listed = basis.current.list
          if (answer.checkBasis !== undefined && listed && answer.checkBasis !== listed) {
            throw new StaleCheck()
          }
          return answer.problems
        })
        .catch((error: unknown) =>
          error instanceof StaleCheck
            ? null
            : // Not finished: every checked tool is unconfirmed, one Orca signs in to too (its
              // grant stays; whether it starts isn't known).
              Object.fromEntries(
                checked.map((tool) => [
                  tool.name,
                  {
                    kind: 'unconfirmed' as const,
                    detail: t(
                      'bots.tools.checkUnfinished',
                      'The native check did not finish. Check again to retry.'
                    )
                  }
                ])
              )
        )
        .then((found) => {
          if (gen !== check.current.generation) {
            return
          }
          check.current.running = false
          if (!found) {
            checkAfresh.current?.()
            return
          }
          setProblems(found)
          shareTools(hostKey, botId, { problems: found, basis: basis.current.checked })
        })
    },
    [client, botId, scope, stopCheck, t, hostKey]
  )

  /** Reads the tools again; `recheck` also checks the servers again (a tool was added or edited). */
  // Only the latest read lands; a recheck asked by one it replaced runs on the latest's answer, and
  // a replaced read settles with the latest, so a caller that navigates after it sees fresh tools.
  const lists = useRef({ generation: 0, recheck: false, latest: Promise.resolve() })
  const reread = useCallback(
    (recheck = false): Promise<void> => {
      if (!client) {
        return Promise.resolve()
      }
      const gen = (lists.current.generation += 1)
      const listSequence = ++nextListSequence
      lists.current.recheck ||= recheck
      const settled = (async (): Promise<void> => {
        try {
          const read = botToolsListRead.interpret(await botToolsListRead.request(client, { botId }))
          if (gen !== lists.current.generation) {
            return await lists.current.latest
          }
          if (!mounted.current) {
            return
          }
          const next = {
            own: read.own ?? [],
            inherited: read.inherited ?? [],
            ...(read.hostMcpServers === undefined ? {} : { hostMcpServers: read.hostMcpServers })
          }
          basis.current.list = read.checkBasis ?? null
          // The shown check ran under other settings (Codex Arguments): it is old, check again.
          if (basis.current.checked !== undefined && basis.current.checked !== basis.current.list) {
            lists.current.recheck = true
          }
          setTools(next)
          shareTools(hostKey, botId, { own: next.own, basis: basis.current.list, listSequence })
          setError(null)
          if (lists.current.recheck) {
            lists.current.recheck = false
            runCheck(next.own)
          }
        } catch (caught) {
          if (gen !== lists.current.generation) {
            return lists.current.latest
          }
          setError(caught instanceof Error ? caught.message : String(caught))
        }
      })()
      lists.current.latest = settled
      return settled
    },
    [client, botId, runCheck, hostKey]
  )
  useEffect(() => {
    checkAfresh.current = () => void reread(true)
  }, [reread])

  useEffect(() => {
    mounted.current = true
    void reread(true)
    return () => {
      mounted.current = false
      stopCheck()
    }
  }, [reread, stopCheck])

  const firstAgain = useRef(again)
  useEffect(() => {
    if (again !== firstAgain.current) {
      void reread()
    }
  }, [again, reread])

  return {
    tools,
    error,
    problems,
    reread,
    checkAgain: () => tools && runCheck(tools.own)
  }
}
