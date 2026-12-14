import { createSettledAgentSessionCommandMenu } from '../../../../../../src/shared/agent-session/requests/agent-session-command-menu-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import * as z from 'zod'
import { isAgentChatPermissionChoice } from '../../../../../../src/shared/agent-launch/permissions/agent-chat-permission-values'
import type { AgentSessionSlashCommand } from '../../../../../../src/shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  bindDeferredRpcOperation,
  defineRpcOperation
} from '../../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../../transport/rpc/rpc-operation-result-reader'
import { defineHostQuery, useHostQuery } from '../../../../query/host-query'
import { hostQueryKey } from '../../../../query/host-query-key'
import { useWorkspaceExecutionHost } from '../../../../navigation/workspace-execution-host'

type PickedAgentParam = Pick<StructuredAgentSessionTargetSelection, 'agent' | 'permissionMode'>

type Reported = {
  client: RpcClient
  hostId: string
  sessionId: string
  pickedAgentKey: string
  commands: readonly AgentSessionSlashCommand[]
}

const sessionCommandsSchema = z.looseObject({
  commandsPending: z.boolean().optional(),
  commands: z
    .array(
      z.looseObject({
        name: z.string(),
        kind: z.enum(['command', 'skill']),
        kindUnspecified: z.literal(true).optional(),
        description: z.string().optional(),
        argumentHint: z.string().optional(),
        path: z.string().optional(),
        unavailableReason: z.string().optional(),
        mcp: z.literal(true).optional()
      })
    )
    .optional()
})

// Older hosts refuse this read; retain their published commands on skip.
const sessionCommandsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-session.commands-or-skip',
    method: 'agentSession.commands',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-session-commands', sessionCommandsSchema)
  })
)

const pickedAgentRpcParam = (pickedAgent: PickedAgentParam | undefined) =>
  pickedAgent
    ? {
        agent: pickedAgent.agent,
        ...(isAgentChatPermissionChoice(pickedAgent.permissionMode)
          ? { permissionMode: pickedAgent.permissionMode }
          : {})
      }
    : undefined

const sessionCommandsQuery = defineHostQuery({
  family: 'agentSession.commands',
  fetch: async (
    client,
    _target,
    input: { sessionId: string; pickedAgent?: string | null; pickedPermissionMode?: string | null },
    previous: readonly AgentSessionSlashCommand[] | null | undefined
  ) => {
    const picked = input.pickedAgent
      ? pickedAgentRpcParam({
          agent: input.pickedAgent,
          permissionMode: input.pickedPermissionMode ?? undefined
        })
      : undefined
    const read = sessionCommandsRead.interpret(
      await sessionCommandsRead.request(client, {
        sessionId: input.sessionId,
        ...(picked ? { pickedAgent: picked } : {})
      })
    )
    return read.accepted && read.value.commands ? read.value.commands : (previous ?? null)
  },
  staleTime: 60_000
})

// Bounded phone frames omit commands; settled menu reads cache briefly across clean `/` reopens until commandsChanged or TTL expiry.
export function useMobileStructuredSessionCommands(args: {
  client: RpcClient | null
  hostId: string | null
  sessionId: string | null
  enabled: boolean
  commandsOnRequest?: boolean
  pickedAgent?: PickedAgentParam
}): {
  commands: readonly AgentSessionSlashCommand[] | undefined
  refresh: () => void
  onMenuOpen?: () => void
  setMenuOpen: (open: boolean) => void
  invalidate: () => void
} {
  const { client, hostId, sessionId, enabled, commandsOnRequest = false, pickedAgent } = args
  const rpcPickedAgent = useMemo(() => pickedAgentRpcParam(pickedAgent), [pickedAgent])
  const pickedAgentKey = rpcPickedAgent
    ? `${rpcPickedAgent.agent}\0${rpcPickedAgent.permissionMode ?? ''}`
    : ''
  const menu = useRef<ReturnType<typeof createSettledAgentSessionCommandMenu> | null>(null)
  const menuOpen = useRef(false)
  const [reported, setReported] = useState<Reported | null>(null)
  const exec = useWorkspaceExecutionHost() ?? 'local'
  const reads = !!hostId && !!sessionId && enabled && !commandsOnRequest
  const queryClient = useQueryClient()
  const queryParams = useMemo(
    () => ({
      sessionId: sessionId ?? '',
      ...(rpcPickedAgent ? { pickedAgent: rpcPickedAgent.agent } : {}),
      ...(rpcPickedAgent?.permissionMode
        ? { pickedPermissionMode: rpcPickedAgent.permissionMode }
        : {})
    }),
    [rpcPickedAgent, sessionId]
  )
  const { data: published } = useHostQuery(
    sessionCommandsQuery,
    { hostId: hostId ?? '', client },
    { exec },
    queryParams,
    { enabled: reads }
  )
  const commandsKey = useMemo(
    () => hostQueryKey(hostId ?? '', sessionCommandsQuery.family, { exec }, queryParams),
    [exec, hostId, queryParams]
  )

  useEffect(() => {
    if (!commandsOnRequest || !enabled || !client || !hostId || !sessionId) {
      return
    }
    const owned = createSettledAgentSessionCommandMenu(
      async () => {
        const reply = await sessionCommandsRead.request(
          client,
          { sessionId, ...(rpcPickedAgent ? { pickedAgent: rpcPickedAgent } : {}) },
          {
            timeoutMs: 30_000,
            failWhenDisconnected: true,
            budgetSpansConnect: true
          }
        )
        const result = sessionCommandsRead.interpret(reply)
        if (!result.accepted) {
          throw new Error('Commands unavailable')
        }
        return result.value
      },
      (result) => {
        if (result.commands !== undefined) {
          setReported({ client, hostId, sessionId, pickedAgentKey, commands: result.commands })
        } else if (!result.commandsPending) {
          setReported((previous) =>
            previous?.client === client &&
            previous.hostId === hostId &&
            previous.sessionId === sessionId &&
            previous.pickedAgentKey === pickedAgentKey
              ? null
              : previous
          )
        }
      }
    )
    menu.current = owned
    if (menuOpen.current) {
      owned.setOpen(true)
    }
    return () => {
      menu.current = null
      owned.dispose()
    }
  }, [client, commandsOnRequest, enabled, hostId, pickedAgentKey, rpcPickedAgent, sessionId])

  const setMenuOpen = useCallback((open: boolean) => {
    menuOpen.current = open
    menu.current?.setOpen(open)
  }, [])
  const invalidate = useCallback(() => menu.current?.invalidate(), [])
  const refresh = useCallback(() => {
    if (commandsOnRequest) {
      menu.current?.invalidate()
      return
    }
    // Read state from the client: reading it off the result would re-render the chat on every fetch.
    // A disabled query is skipped, so a read queued behind one in flight never runs against a gone host.
    const filters = { queryKey: commandsKey, exact: true }
    const state = queryClient.getQueryState(commandsKey)
    // Without data TanStack joins the read in flight, which may predate a newly installed skill: read once more after it.
    void (state?.data === undefined && state?.fetchStatus === 'fetching'
      ? queryClient
          .refetchQueries(filters, { cancelRefetch: false })
          .then(() => queryClient.refetchQueries(filters, { cancelRefetch: false }))
      : queryClient.refetchQueries(filters))
  }, [commandsKey, commandsOnRequest, queryClient])

  return {
    // A menu-read answer outlives the capability flag, which resets while a reconnect re-probes the host.
    commands:
      reported?.client === client &&
      reported.hostId === hostId &&
      reported.sessionId === sessionId &&
      reported.pickedAgentKey === pickedAgentKey
        ? reported.commands
        : !commandsOnRequest && hostId && sessionId
          ? (published ?? undefined)
          : undefined,
    refresh,
    onMenuOpen: commandsOnRequest ? undefined : refresh,
    setMenuOpen,
    invalidate
  }
}
