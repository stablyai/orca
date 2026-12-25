import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

/** A project group's label: a bare home path reads as "Home folder"; the path stays beside it. */
export function resourceProjectGroupLabel(repoName: string, t: Translate = translate): string {
  return repoName.trim() === '~' ? t('resourceManager.homeFolder', 'Home folder') : repoName
}
