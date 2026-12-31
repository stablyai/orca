import { readCallerPaneKey } from '#shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { readInjectedAgentSessionId } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { validateAgentWaitReason } from '#shared/agent-status/wait-reason/agent-wait-reason'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { AgentSetWaitReasonResult } from '#shared/agent-conversations/agent-conversation-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

export type WaitReasonRpcClient = {
  isRemote: boolean
  call: (
    method: 'agent.setWaitReason',
    params: {
      reason: string | null
      sessionId?: string
      terminalHandle?: string
      paneKey?: string
    }
  ) => Promise<RuntimeRpcSuccess<AgentSetWaitReasonResult>>
}

type CallerTarget = { sessionId: string } | { terminalHandle?: string; paneKey?: string }

function resolveSelfWaitReasonTarget(
  client: WaitReasonRpcClient,
  env: NodeJS.ProcessEnv = process.env
): CallerTarget {
  if (client.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Cannot set a wait reason on another host with --environment: run `orca agent wait-reason` directly inside the session on its own host.'
    )
  }
  const sessionId = readInjectedAgentSessionId(env)
  if (sessionId) {
    return { sessionId }
  }
  const terminalHandle = env.ORCA_TERMINAL_HANDLE?.trim() || undefined
  const paneKey = readCallerPaneKey(env)
  if (terminalHandle || paneKey) {
    return {
      ...(terminalHandle ? { terminalHandle } : {}),
      ...(paneKey ? { paneKey } : {})
    }
  }
  throw new RuntimeClientError(
    'no_active_sender_terminal',
    'Could not identify the calling Orca chat session or terminal. Run `orca agent wait-reason` inside an Orca chat or terminal session.'
  )
}

function parseWaitReasonFlag(flags: ReadonlyMap<string, string | boolean>): string | null {
  const clear = flags.get('clear') === true
  const rawReason = flags.get('reason')
  const hasReason = rawReason !== undefined
  if (clear && hasReason) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Cannot combine a wait reason with --clear. Pass either a short wait reason or --clear.'
    )
  }
  if (clear) {
    return null
  }
  if (typeof rawReason !== 'string') {
    throw new RuntimeClientError(
      'invalid_argument',
      'Provide a short wait reason (e.g. `orca agent wait-reason "Waiting on CI"`) or pass --clear.'
    )
  }
  const validated = validateAgentWaitReason(rawReason)
  if (!validated.ok) {
    throw new RuntimeClientError('invalid_argument', validated.error)
  }
  return validated.value
}

function formatWaitReasonOutput(result: AgentSetWaitReasonResult): string {
  if (result.waitReason !== null) {
    return `Wait reason set: ${result.waitReason}`
  }
  return result.cleared ? 'Wait reason cleared.' : 'No wait reason was set.'
}

export async function runAgentWaitReason(args: {
  flags: ReadonlyMap<string, string | boolean>
  client: WaitReasonRpcClient
  json: boolean
  env?: NodeJS.ProcessEnv
}): Promise<void> {
  const reason = parseWaitReasonFlag(args.flags)
  const target = resolveSelfWaitReasonTarget(args.client, args.env)
  const result = await args.client
    .call('agent.setWaitReason', {
      reason,
      ...target
    })
    .catch((error: unknown) => {
      if (error instanceof RuntimeClientError && isMethodMissing(error, HOSTS_BEFORE.v1_4_329)) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'This Orca host does not support `orca agent wait-reason` yet. Update Orca on that host to publish wait reasons.'
        )
      }
      throw error
    })
  printResult(result, args.json, formatWaitReasonOutput)
}

export const AGENT_WAIT_REASON_HANDLERS: Record<string, CommandHandler> = {
  'agent wait-reason': async ({ flags, client, json }) => {
    await runAgentWaitReason({ flags, client, json })
  }
}
