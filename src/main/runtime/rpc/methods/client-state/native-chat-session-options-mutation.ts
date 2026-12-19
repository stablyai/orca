import { botOfSession } from '../../../../bots/bot-session-tabs'
import { withoutSendCheckedEffortPicks } from '../../../../native-chat/agent-session-wire/options/send-checked-effort-picks'
import type { NativeChatSessionOptionSettingsMutation } from '../../../../../shared/native-chat/input/native-chat-session-options'
import type { RpcContext } from '../../core'

export function mutateNativeChatSessionOptions(
  params: NativeChatSessionOptionSettingsMutation,
  runtime: RpcContext['runtime']
) {
  const mutation = withoutSendCheckedEffortPicks(params)
  if (
    mutation.type === 'apply-picks' &&
    mutation.agent === 'codex' &&
    mutation.sessionId &&
    mutation.picks.length
  ) {
    const bot = runtime.bots.enabled() ? botOfSession(runtime.bots, mutation.sessionId) : null
    if (!bot) {
      runtime.updateClientNativeChatSessionOptions(mutation)
    }
  }
  return { ok: true as const }
}
