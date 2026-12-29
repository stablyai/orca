import { useTranslate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { BOTS_GROUP_COMPACT_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { botGroupCompactCommand } from '../../../../../shared/bots/groups/bot-group-compact-command'
import { roomMentions } from '../../../../../shared/bots/groups/bot-group-mentions'
import { findMarkdownCodeBlocks } from '#shared/markdown/blank-markdown-sync'
import type { NativeChatStructuredComposerTransport } from '../../native-chat/composer/submit/native-chat-structured-composer-transport'

/** The room composer's commands: `/compact` goes out as a post its host runs, any other is refused. */
export function useBotGroupCommands(
  group: BotGroup | undefined,
  bots: readonly Bot[]
): Pick<NativeChatStructuredComposerTransport, 'conversationCommands' | 'dispatchCommand'> {
  const t = useTranslate()
  const target = group ? botTarget(group) : null
  const remote = target !== null && runtimeTargetEnvironmentId(target) !== null
  const capability = useStructuredAgentSessionHostCapabilityState(
    remote ? target : null,
    BOTS_GROUP_COMPACT_RUNTIME_CAPABILITY,
    true
  )
  const hostCompacts = !remote || capability === 'supported'
  return {
    ...(hostCompacts ? { conversationCommands: ['compact'] } : {}),
    dispatchCommand: async (text) => {
      // An older host would pay for a reply to these words, `@Name` first or not.
      const compact =
        group !== undefined &&
        botGroupCompactCommand(text, roomMentions(text, group, bots, findMarkdownCodeBlocks)) !==
          null
      // A second slash in the first token indicates a path. Command arguments may contain paths too.
      const refused = compact ? !hostCompacts : /^\/[^\s/]*(?:\s|$)/.test(text)
      return refused
        ? {
            handled: true,
            accepted: false,
            error: t(
              'bots.groups.useEachBotSNativeSessionForCommands',
              'Use each bot’s native session for commands.'
            )
          }
        : { handled: false, accepted: false, error: null }
    }
  }
}
