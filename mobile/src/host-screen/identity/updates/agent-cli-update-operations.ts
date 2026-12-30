// The two RPCs Edit computer's agent CLI rows use; both run on the computer whose CLIs they are.
import * as z from 'zod'
import {
  isAgentCliUpdateAgent,
  type AgentCliChannelLag,
  type AgentCliUpdate,
  type AgentCliUpdateAgent,
  type AgentCliUpdateCheckResult,
  type AgentCliUpdateRunResult
} from '../../../../../src/shared/agent-launch/installation/agent-cli-update'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'

const UpdateSchema = z.looseObject({
  agent: z.string(),
  installedVersion: z.string(),
  latestVersion: z.string(),
  command: z.string(),
  message: z.string().optional().catch(undefined),
  runnable: z.boolean(),
  models: z
    .array(z.looseObject({ id: z.string(), name: z.string(), minVersion: z.string() }))
    .optional()
    .catch(undefined)
})

const ChannelLagSchema = z.looseObject({
  agent: z.string(),
  installedVersion: z.string(),
  channelLatestVersion: z.string(),
  models: z.array(z.looseObject({ id: z.string(), name: z.string(), minVersion: z.string() })),
  switchCommand: z.string().optional().catch(undefined)
})

// One malformed or unknown-agent row drops alone, so a newer host's extra agent never hides the rest.
const UpdatesSchema = z
  .looseObject({
    updates: z.array(z.unknown()),
    current: z.array(z.unknown()).optional().catch(undefined),
    installed: z.record(z.string(), z.string()).optional().catch(undefined),
    channelLags: z.array(z.unknown()).optional().catch(undefined)
  })
  .transform(({ updates, current, installed, channelLags }): AgentCliUpdateCheckResult => {
    const lags = channelLags?.flatMap(readChannelLag)
    return {
      updates: updates.flatMap(readUpdate),
      ...(current
        ? {
            current: current.filter(
              (a): a is AgentCliUpdateAgent => typeof a === 'string' && isAgentCliUpdateAgent(a)
            )
          }
        : {}),
      ...(installed ? { installed } : {}),
      ...(lags?.length ? { channelLags: lags } : {})
    }
  })

function readChannelLag(raw: unknown): AgentCliChannelLag[] {
  const parsed = ChannelLagSchema.safeParse(raw)
  if (!parsed.success || !isAgentCliUpdateAgent(parsed.data.agent)) {
    return []
  }
  const { agent, installedVersion, channelLatestVersion, models, switchCommand } = parsed.data
  return [
    {
      agent,
      installedVersion,
      channelLatestVersion,
      models,
      ...(switchCommand ? { switchCommand } : {})
    }
  ]
}

function readUpdate(raw: unknown): AgentCliUpdate[] {
  const parsed = UpdateSchema.safeParse(raw)
  if (!parsed.success || !isAgentCliUpdateAgent(parsed.data.agent)) {
    return []
  }
  const { agent, installedVersion, latestVersion, command, message, runnable, models } = parsed.data
  return [
    {
      agent,
      installedVersion,
      latestVersion,
      command,
      ...(message ? { message } : {}),
      runnable,
      ...(models ? { models } : {})
    }
  ]
}

const RunResultSchema = z
  .looseObject({
    ok: z.boolean(),
    output: z.string().catch(''),
    command: z.string().optional(),
    latestVersion: z.string().optional().catch(undefined),
    stopReason: z.object({ code: z.string(), offset: z.number() }).optional().catch(undefined)
  })
  .transform(({ ok, output, command, latestVersion, stopReason }): AgentCliUpdateRunResult =>
    ok
      ? { ok: true }
      : {
          ok: false,
          output,
          ...(stopReason ? { stopReason } : {}),
          ...(command ? { command } : {}),
          ...(latestVersion ? { latestVersion } : {})
        }
  )

export const agentCliUpdatesCheck = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentCliUpdate.check',
    method: 'agentCliUpdate.check',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-cli-updates', UpdatesSchema)
  })
)

export const agentCliUpdateRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agentCliUpdate.run',
    method: 'agentCliUpdate.run',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-cli-update-run', RunResultSchema)
  })
)
