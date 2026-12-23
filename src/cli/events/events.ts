import {
  AGENT_STATUS_EVENT_TYPE,
  AgentStatusEventBatchSchema,
  AgentStatusEventSubscriptionSchema,
  type AgentStatusEventBatch,
  type AgentStatusEventRecord
} from '../../shared/rpc-contract/events/agent-status-events'
import { getPresentStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

type EventLine = AgentStatusEventRecord | { type: 'subscription_started' | 'events_lost' }

async function writeEvent(event: EventLine): Promise<boolean> {
  const stdout = process.stdout
  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => reject(error)
      stdout.once('error', onError)
      try {
        // Wait for stdout before requesting another batch, so a slow pipe cannot grow the CLI buffer.
        stdout.write(`${JSON.stringify(event)}\n`, (error) => {
          if (error) {
            // Node emits 'error' after invoking this callback.
            reject(error)
          } else {
            stdout.off('error', onError)
            resolve()
          }
        })
      } catch (error) {
        stdout.off('error', onError)
        reject(error)
      }
    })
    return true
  } catch (error) {
    if (errorCode(error) === 'EPIPE' || errorCode(error) === 'ERR_STREAM_DESTROYED') {
      return false
    }
    throw error
  }
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

const subscribe: CommandHandler = async ({ client, flags, json }) => {
  if (!json) {
    throw new RuntimeClientError('invalid_argument', 'orca events subscribe requires --json.')
  }
  const type = getPresentStringFlag(flags, 'type')
  if (type !== undefined && type !== AGENT_STATUS_EVENT_TYPE) {
    throw new RuntimeClientError('invalid_argument', `--type must be ${AGENT_STATUS_EVENT_TYPE}.`)
  }
  const worktree = getPresentStringFlag(flags, 'worktree')
  const terminal = getPresentStringFlag(flags, 'terminal')
  let subscriptionId: string
  try {
    const { result } = await client.call<unknown>('events.agentStatusStart', {
      worktree,
      terminal
    })
    const start = AgentStatusEventSubscriptionSchema.safeParse(result)
    if (!start.success) {
      throw new RuntimeClientError('invalid_response', 'The host returned an invalid subscription.')
    }
    subscriptionId = start.data.subscriptionId
  } catch (error) {
    if (errorCode(error) === 'method_not_found') {
      throw new RuntimeClientError(
        'method_not_found',
        'The selected Orca host does not support event subscriptions. Update that host to use this command.'
      )
    }
    throw error
  }

  const params = { subscriptionId }
  try {
    if (!(await writeEvent({ type: 'subscription_started' }))) {
      return
    }
    for (;;) {
      let batch: AgentStatusEventBatch
      try {
        const { result } = await client.call<unknown>('events.agentStatusRead', params)
        const decoded = AgentStatusEventBatchSchema.safeParse(result)
        batch = decoded.success ? decoded.data : { kind: 'lost' }
      } catch {
        // A failed read may have advanced the host's queue, so retrying could hide a gap.
        batch = { kind: 'lost' }
      }
      if (batch.kind === 'lost') {
        if (await writeEvent({ type: 'events_lost' })) {
          process.exitCode = 1
        }
        return
      }
      for (const event of batch.events) {
        if (!(await writeEvent(event))) {
          return
        }
      }
    }
  } finally {
    // A default Ctrl-C closes the RPC socket; the host expires subscriptions without a stop call.
    await client.call('events.agentStatusStop', params, { timeoutMs: 1_000 }).catch(() => {})
  }
}

export const EVENT_HANDLERS: Record<string, CommandHandler> = {
  'events subscribe': subscribe
}
