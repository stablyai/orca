import type { SkillSourceKind } from '#shared/skills/discovery/skills'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'

// Repo-scoped roots also include folder workspaces; call them Workspace consistently with eligibility copy.
export function sourceKindLabel(kind: SkillSourceKind, t: Translate = translate): string {
  switch (kind) {
    case 'home':
      return t('auto.components.skills.sourceKind.home', 'Home')
    case 'repo':
      return t('auto.components.skills.sourceKind.workspace', 'Workspace')
    case 'bundled':
      return t('auto.components.skills.sourceKind.bundled', 'Bundled')
    case 'plugin':
      return t('auto.components.skills.sourceKind.plugin', 'Plugin')
  }
}

const DAY_MS = 24 * 60 * 60 * 1000

export function skillUpdatedLabel(
  updatedAt: number | null,
  options: Intl.DateTimeFormatOptions,
  t: Translate,
  intlLocale: string | undefined
): string {
  // Codex unpacks its plugins with file times of 1970.
  return updatedAt && updatedAt > DAY_MS
    ? uiDateTimeFormat(options, intlLocale).format(new Date(updatedAt))
    : t('auto.components.skills.SkillRow.updatedUnknown', 'No date')
}

export function skillCountLabel(count: number, t: Translate = translate): string {
  return t('auto.components.skills.count.skill', '{{count}} skills', {
    count,
    defaultValue_one: '{{count}} skill'
  })
}

export function sourceCountLabel(count: number, t: Translate = translate): string {
  return t('auto.components.skills.count.source', '{{count}} sources', {
    count,
    defaultValue_one: '{{count}} source'
  })
}

export function fileCountLabel(count: number, t: Translate = translate): string {
  return t('auto.components.skills.count.file', '{{count}} files', {
    count,
    defaultValue_one: '{{count}} file'
  })
}

export function shareLinkCountLabel(count: number, t: Translate = translate): string {
  return t('auto.components.skills.count.link', '{{count}} links', {
    count,
    defaultValue_one: '{{count}} link'
  })
}

export function resultCountLabel(count: number, t: Translate = translate): string {
  return t('auto.components.skills.count.result', '{{count}} results', {
    count,
    defaultValue_one: '{{count}} result'
  })
}

export function selectedCountLabel(count: number, t: Translate = translate): string {
  return t('auto.components.skills.count.selected', '{{count}} selected', { count })
}

export function shareSelectionActionLabel(count: number, t: Translate = translate): string {
  return t('auto.components.skills.count.share', 'Share {{count}} skills', {
    count,
    defaultValue_one: 'Share {{count}} skill'
  })
}

export function installSkillsActionLabel(count: number, t: Translate = translate): string {
  return t('auto.components.skills.count.install', 'Install {{count}} skills', {
    count,
    defaultValue_one: 'Install {{count}} skill'
  })
}

export function retrySkillsActionLabel(count: number, t: Translate = translate): string {
  return t('auto.components.skills.count.retry', 'Retry {{count}} skills', {
    count,
    defaultValue_one: 'Retry {{count}} skill'
  })
}
