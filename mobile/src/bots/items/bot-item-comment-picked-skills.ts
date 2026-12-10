import type { BotItemCommentSkill } from '../../../../src/shared/bots/items/bot-items'
import type { useMobileNativeChatComposerMenu } from '../../session/native-chat/composer/menus/use-mobile-native-chat-composer-menu'
import { SkillRefLimitError } from '../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { sentBotItemCommentSkills } from '../../../../src/shared/bots/items/bot-item-comment-skills'

// Skills picked into each item's draft, by the file the comment's mail names.
const picked = new Map<string, readonly BotItemCommentSkill[]>()
const NONE: readonly BotItemCommentSkill[] = []

export function pickBotItemCommentSkill(
  key: string,
  skill: Parameters<
    NonNullable<Parameters<typeof useMobileNativeChatComposerMenu>[0]['onPickSkill']>
  >[0]
): void {
  // A scanned skill names no file chat would send; the comment's mail names the one it was found at.
  const path = skill.path ?? skill.sources[0]?.skillFilePath
  if (!path) {
    return
  }
  const name = skill.token.slice(1)
  picked.set(key, [
    ...(picked.get(key) ?? NONE).filter((held) => held.name !== name),
    { name, path }
  ])
}

export function sentPickedBotItemCommentSkills(
  key: string,
  text: string,
  agent: Parameters<typeof sentBotItemCommentSkills>[2]
): BotItemCommentSkill[] | null {
  try {
    return sentBotItemCommentSkills(text, picked.get(key) ?? NONE, agent)
  } catch (error) {
    if (error instanceof SkillRefLimitError) {
      return null
    }
    throw error
  }
}

export function clearPickedBotItemCommentSkills(key: string): void {
  picked.delete(key)
}
