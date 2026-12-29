import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { BOTS_DISABLED_CODE } from '../../../shared/bots-switch'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../shared/connector-bot-slack-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { botHostTarget } from './bot-hosts'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'

/**
 * An account's Slack grant, through the first of its hosts with bots on. Only a bots-off refusal moves
 * on to the next: it comes before the cloud is called, so a single-use Slack token is never sent twice.
 */
export function slackGrantCalls(hostIds: readonly ExecutionHostId[]) {
  const callFirstWithBotsOn = async <
    Method extends 'bots.slack.saveGrant' | 'bots.slack.forgetGrant'
  >(
    method: Method,
    args: RpcSendParams<Method>
  ): Promise<{
    hostId: ExecutionHostId
    result: RpcResultByMethod[Method] | { ok: false; error: string }
  }> => {
    const failed = { ok: false as const, error: BOT_SLACK_DESKTOP_ERRORS.failed }
    for (const hostId of hostIds) {
      try {
        const target = botHostTarget(hostId)
        return {
          hostId,
          result: await callRuntimeRpc<RpcResultByMethod[Method]>(target, method, args)
        }
      } catch (error) {
        if (!(error instanceof RuntimeRpcCallError && error.code === BOTS_DISABLED_CODE)) {
          return { hostId, result: failed }
        }
      }
    }
    return { hostId: hostIds[0], result: failed }
  }
  return {
    save: (args: { refreshToken: string }) => callFirstWithBotsOn('bots.slack.saveGrant', args),
    forget: (args: { teamId: string }) => callFirstWithBotsOn('bots.slack.forgetGrant', args)
  }
}
