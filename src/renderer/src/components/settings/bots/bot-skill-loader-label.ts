import type { BotAgentSkillsFolder } from '../../../../../shared/bots/bot-package'

/** No label when every supported loader reaches the skill, or no loader metadata was supplied. */
export function loadedByLabel(
  loadedBy: readonly BotAgentSkillsFolder[] | undefined,
  t: (key: string, fallback: string) => string
): string | undefined {
  if (!loadedBy) {
    return undefined
  }
  const claude = loadedBy.includes('claude')
  const agents = loadedBy.includes('agents')
  const gajae = loadedBy.includes('gajae-code')
  if (agents) {
    if (claude) {
      return gajae ? undefined : t('settings.bots.skills.notGajaeCode', 'Not for Gajae Code')
    }
    return gajae
      ? t('settings.bots.skills.notClaude', 'Not for Claude')
      : t('settings.bots.skills.notClaudeOrGajaeCode', 'Not for Claude or Gajae Code')
  }
  if (gajae) {
    return claude ? 'Claude · Gajae Code' : 'Gajae Code'
  }
  return claude
    ? t('settings.bots.skills.claudeOnly', 'Claude only')
    : t('settings.bots.skills.notLoaded', 'No agent loads it')
}
