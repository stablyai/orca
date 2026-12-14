import { homedir } from 'node:os'
import type { BotCreateParams } from '../../../../shared/rpc-contract/bots-params'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import { isPersonRpcCaller } from '../callers/rpc-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../core'
import { resolveStructuredAgentCommandAsync } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../agent-session/launch/structured-agent-launch-support'
import { readOpenClawAgents } from '../../../openclaw/openclaw-session-context'

export function requireGatewayOwner(context: RpcContext) {
  if (!isPersonRpcCaller(context) || botShareScopeOf(context)) {
    throw new InvalidArgumentError('Only the owner can select or change OpenClaw access.')
  }
}

export async function listBotGatewayAgents(context: RpcContext) {
  requireGatewayOwner(context)
  const settings = context.runtime.requireStore().getSettings()
  const env = await resolveHostStructuredAgentLaunchEnvironment('openclaw', settings)
  const { command, prefixArgs } = await resolveStructuredAgentCommandAsync('openclaw', settings, {
    pathEnv: env.PATH ?? env.Path,
    homePath: env.HOME ?? env.USERPROFILE ?? homedir()
  })
  const { agents } = await readOpenClawAgents({
    command,
    prefixArgs,
    env,
    cwd: homedir(),
    signal: context.signal
  })
  return agents.map((agent) => agent.id)
}

export function requireGatewayTarget(target: string | undefined, agents: readonly string[]) {
  if (!target || !agents.includes(target)) {
    throw new InvalidArgumentError('Choose an available OpenClaw agent for this bot.')
  }
}

export async function validateGatewayCreation(
  params: Pick<BotCreateParams, 'agent' | 'gatewayAgent'>,
  context: RpcContext
) {
  if (params.agent === 'openclaw') {
    if (!params.gatewayAgent) {
      throw new InvalidArgumentError('Choose an OpenClaw agent for this bot.')
    }
    requireGatewayTarget(params.gatewayAgent, await listBotGatewayAgents(context))
  } else if (params.gatewayAgent !== undefined) {
    throw new InvalidArgumentError('Only OpenClaw bots can select a Gateway agent.')
  }
}
