import React from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  githubItemRepositoryName,
  type GitHubNumberChoice
} from '@/lib/work-items/github/group-github-number-lookup'
import type { RowEntry } from '@/lib/workspace/creation/smart-workspace-name-field-model'

export function githubRowRepository(row: RowEntry): string | null {
  return row.kind === 'github' ? githubItemRepositoryName(row.item) : null
}

/** Why Create stopped at a typed `#5`, above the items it could mean. */
export function GitHubNumberChoiceQuestion({
  choice
}: {
  choice: GitHubNumberChoice
}): React.JSX.Element {
  const t = useTranslate()
  const list = new Intl.ListFormat(useIntlLocale(), { type: 'conjunction' })
  const { number, items, uncheckedRepoNames } = choice
  // The list below is small, and each row names its repo.
  const nameSome = (names: string[]): string =>
    list.format(
      names.length > 4
        ? [
            ...names.slice(0, 3),
            t('workspace.githubNumberChoice.more', '{{count}} more', { count: names.length - 3 })
          ]
        : names
    )
  return (
    <p role="alert" className="px-3 pt-2 pb-1 text-xs text-muted-foreground">
      {uncheckedRepoNames.length > 0
        ? `${t(
            'workspace.githubNumberChoice.unchecked',
            'Couldn’t check {{repos}} for #{{number}}.',
            {
              repos: nameSome(uncheckedRepoNames),
              number
            }
          )} `
        : null}
      {items.length > 1
        ? t('workspace.githubNumberChoice.pickOne', '#{{number}} exists in {{repos}}. Pick one.', {
            number,
            repos: nameSome(items.map((item) => githubItemRepositoryName(item) ?? item.url))
          })
        : t('workspace.githubNumberChoice.pickFound', 'Pick the one that was found to use it.')}
    </p>
  )
}
