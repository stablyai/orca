import type { Translate } from '@/i18n/use-translate'
import { botTemplateText } from '#shared/bots/create/bot-template-text'
import {
  botTemplateGroups,
  botTemplateMatch,
  type BotTemplateGroup,
  type BotTemplateMatch
} from '#shared/bots/create/bot-template-view'
import { botTemplateCategoryLabel } from './bot-template-labels'

/** The templates a search finds, by category, and why each one matched. */
export function searchBotTemplates(
  query: string,
  t: Translate
): { matches: BotTemplateGroup[]; results: Map<string, BotTemplateMatch> } {
  const results = new Map<string, BotTemplateMatch>()
  const matches = botTemplateGroups((template) => {
    const match = botTemplateMatch(
      template,
      query,
      (category) => botTemplateCategoryLabel(category, t),
      (english) => botTemplateText(english, t)
    )
    if (match) {
      results.set(template.id, match)
    }
    return match !== null
  })
  return { matches, results }
}
