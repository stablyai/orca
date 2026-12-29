import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isLogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import { refusedRpcMessageOrFallback } from '../../transport/rpc/rpc-refusal-message'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { TerminalQuickCommand } from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-types'
import type { TerminalQuickCommandProjectSetup } from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-project-scope'
import {
  quickCommandProjectSetupsRead,
  quickCommandsRead,
  quickCommandsWrite
} from './mobile-quick-command-operations'

import {
  applyTerminalQuickCommandMutation,
  parseNormalizedTerminalQuickCommands,
  type TerminalQuickCommandMutation
} from '../../../../src/shared/terminal/quick-commands/terminal-quick-commands'

type Args = {
  client: RpcClient | null
  // Hydrate only while open; session screens do not otherwise need quick-command settings.
  enabled: boolean
  // Repo-scoped commands match sibling checkouts of the same project; without a repo only globals show.
  readProjectSetups: boolean
}

type QuickCommandsState = {
  commands: TerminalQuickCommand[]
  projectSetups: readonly TerminalQuickCommandProjectSetup[]
  loading: boolean
  ready: boolean
  error: string | null
  // Serialize optimistic writes and adopt the host’s canonical result.
  persist: (mutation: TerminalQuickCommandMutation) => Promise<boolean>
}

type QuickCommandError = {
  kind: 'loadFailed' | 'saveFailed'
  message?: string
}

type PendingMutation = {
  id: number
  mutation: TerminalQuickCommandMutation
}

type MutationContext = {
  client: RpcClient
  confirmed: TerminalQuickCommand[]
  pending: PendingMutation[]
  queue: Promise<void>
  nextMutationId: number
}

const LOAD_CUTOVER_MAX_RETRIES = 5
const EMPTY_PROJECT_SETUPS: readonly TerminalQuickCommandProjectSetup[] = []

// Relay-to-direct cutover can reject reads while still connected; safely replay instead of leaving the sheet empty.
async function requestWithCutoverRetry(
  request: () => Promise<RpcResponse>,
  cancelled: () => boolean
): Promise<RpcResponse> {
  for (let migrationRetry = 0; ; migrationRetry += 1) {
    try {
      return await request()
    } catch (error) {
      if (
        cancelled() ||
        !isLogicalClientCutoverError(error) ||
        migrationRetry >= LOAD_CUTOVER_MAX_RETRIES
      ) {
        throw error
      }
    }
  }
}

function parseProjectSetups(
  reply: RpcResponse | null
): readonly TerminalQuickCommandProjectSetup[] {
  try {
    const setups = reply && quickCommandProjectSetupsRead.interpret(reply)
    return setups?.accepted ? setups.value.setups : EMPTY_PROJECT_SETUPS
  } catch {
    return EMPTY_PROJECT_SETUPS
  }
}

export function useQuickCommands({ client, enabled, readProjectSetups }: Args): QuickCommandsState {
  const t = useMobileTranslation()
  const [commands, setCommands] = useState<TerminalQuickCommand[]>([])
  const [projectSetups, setProjectSetups] = useState(EMPTY_PROJECT_SETUPS)
  const [loading, setLoading] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<QuickCommandError | null>(null)
  const commandsRef = useRef<TerminalQuickCommand[]>([])
  const operationIdRef = useRef(0)
  const mutationContextRef = useRef<MutationContext | null>(null)
  // Changes with each reconnect, so an open sheet reads the list again.
  const connectedAt = useSyncExternalStore(
    useCallback((onChange) => client?.onStateChange(onChange) ?? (() => {}), [client]),
    () => client?.getLastConnectedAt() ?? null
  )

  useEffect(() => {
    if (!enabled || !client) {
      setReady(false)
      return
    }
    let mutationContext = mutationContextRef.current
    if (mutationContext?.client !== client) {
      // Old-host requests must neither delay nor update new-host mutations.
      mutationContext = {
        client,
        confirmed: [],
        pending: [],
        queue: Promise.resolve(),
        nextMutationId: 0
      }
      mutationContextRef.current = mutationContext
      commandsRef.current = []
      setCommands([])
    }
    let stale = false
    const operationId = operationIdRef.current + 1
    operationIdRef.current = operationId
    setLoading(true)
    setReady(false)
    setError(null)
    const cancelled = () =>
      stale ||
      operationId !== operationIdRef.current ||
      mutationContextRef.current !== mutationContext

    void (async () => {
      try {
        // Wait for overlapping saves before reading so stale snapshots cannot replace their canonical result.
        await mutationContext.queue
        if (cancelled()) {
          return
        }
        const [response, setupsReply] = await Promise.all([
          requestWithCutoverRetry(() => quickCommandsRead.request(client), cancelled),
          readProjectSetups
            ? requestWithCutoverRetry(
                () => quickCommandProjectSetupsRead.request(client),
                cancelled
              ).catch(() => null)
            : null
        ])
        if (cancelled()) {
          return
        }
        setProjectSetups(parseProjectSetups(setupsReply))
        let next
        try {
          next = parseNormalizedTerminalQuickCommands(quickCommandsRead.interpret(response))
        } catch (err) {
          setError({
            kind: 'loadFailed',
            message: refusedRpcMessageOrFallback(err, '') || undefined
          })
          return
        }
        if (!next) {
          setError({ kind: 'loadFailed' })
          return
        }
        mutationContext.confirmed = next
        commandsRef.current = next
        setCommands(next)
        setReady(true)
      } catch (err) {
        if (!cancelled()) {
          setError({ kind: 'loadFailed', message: err instanceof Error ? err.message : undefined })
        }
      } finally {
        if (!cancelled()) {
          setLoading(false)
        }
      }
    })()

    return () => {
      stale = true
    }
  }, [client, connectedAt, enabled, readProjectSetups])

  const persist = useCallback(
    async (commandMutation: TerminalQuickCommandMutation) => {
      // Wait for the rollback baseline; mutating before load would invent recovery state.
      const mutationContext = mutationContextRef.current
      if (!client || loading || !ready || mutationContext?.client !== client) {
        return false
      }
      const mutation: PendingMutation = {
        id: mutationContext.nextMutationId + 1,
        mutation: commandMutation
      }
      mutationContext.nextMutationId = mutation.id
      mutationContext.pending.push(mutation)
      const optimistic = applyTerminalQuickCommandMutation(commandsRef.current, commandMutation)
      commandsRef.current = optimistic
      setCommands(optimistic)
      setError(null)

      const send = async (): Promise<boolean> => {
        let succeeded = false
        let failureMessage: QuickCommandError | null = null
        try {
          const response = await quickCommandsWrite.request(client, {
            mutation: commandMutation
          })
          let confirmed
          try {
            confirmed = parseNormalizedTerminalQuickCommands(quickCommandsWrite.interpret(response))
          } catch (err) {
            failureMessage = {
              kind: 'saveFailed',
              message: refusedRpcMessageOrFallback(err, '') || undefined
            }
            return false
          }
          if (!confirmed) {
            // An invalid payload is not an empty list: adopting it could erase host commands on the next write.
            failureMessage = { kind: 'saveFailed' }
            return false
          }
          mutationContext.confirmed = confirmed
          succeeded = true
          return true
        } catch (err) {
          failureMessage = {
            kind: 'saveFailed',
            message: err instanceof Error ? err.message : undefined
          }
          return false
        } finally {
          mutationContext.pending = mutationContext.pending.filter(
            (pending) => pending.id !== mutation.id
          )
          if (mutationContextRef.current === mutationContext) {
            const next = mutationContext.pending.reduce(
              (current, pending) => applyTerminalQuickCommandMutation(current, pending.mutation),
              mutationContext.confirmed
            )
            commandsRef.current = next
            setCommands(next)
            const hasNewerMutation = mutationContext.pending.some(
              (pending) => pending.id > mutation.id
            )
            if (!hasNewerMutation) {
              setError(succeeded ? null : failureMessage)
            }
          }
        }
      }
      const request = mutationContext.queue.then(send, send)
      mutationContext.queue = request.then(
        () => undefined,
        () => undefined
      )
      return await request
    },
    [client, loading, ready]
  )

  const errorMessage =
    error === null
      ? null
      : (error.message ??
        (error.kind === 'loadFailed'
          ? t('session.useQuickCommands.loadFailed', 'Failed to load quick commands')
          : t('session.useQuickCommands.saveFailed', 'Failed to save quick command')))

  return { commands, projectSetups, loading, ready, error: errorMessage, persist }
}
