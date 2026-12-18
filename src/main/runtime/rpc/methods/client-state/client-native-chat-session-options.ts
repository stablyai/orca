import { keepSessionPicksOnBot } from '../../../../bots/bot-session-option-picks'
import { withoutSendCheckedEffortPicks } from '../../../../native-chat/agent-session-wire/options/send-checked-effort-picks'
import { defineMethod } from '../../core'
import { NativeChatSessionOptionsMutation } from '../../../../../shared/rpc-contract/client-ui/client-settings-params'

export const mutateNativeChatSessionOptions = defineMethod({
  name: 'settings.mutateNativeChatSessionOptions',
  permission: 'settings-write',
  share: 'not-shared',
  params: NativeChatSessionOptionsMutation,
  handler: async (params, { runtime }) => {
    const mutation = withoutSendCheckedEffortPicks(params)
    if (mutation.type === 'apply-picks' && mutation.sessionId && mutation.picks.length) {
      const bot = await keepSessionPicksOnBot(runtime.bots, mutation, undefined, runtime.lookAround)
      if (!bot && mutation.agent === 'codex') {
        runtime.updateClientNativeChatSessionOptions(mutation)
      }
    }
    return { ok: true as const }
  }
})
