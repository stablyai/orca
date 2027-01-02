import { useState } from 'react'
import type { Repo } from '#shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'

export function getRepositoryDictationVocabularySearchEntry(
  t: Translate = translate
): SettingsSearchEntry {
  return {
    title: t('components.RepositoryDictationVocabularySection.title', 'Share dictation vocabulary'),
    description: t(
      'components.RepositoryDictationVocabularySection.description',
      'Let external dictation tools read filtered workspace symbol terms, agent conversation identifiers, and your personal dictation dictionary terms with spoken aliases for this project through local CLI or RPC. Never shares source files or chat transcripts.'
    ),
    keywords: searchKeywords(
      [
        ['components.RepositoryDictationVocabularySection.keywordDictation', 'dictation'],
        ['components.RepositoryDictationVocabularySection.keywordVocabulary', 'vocabulary'],
        ['components.RepositoryDictationVocabularySection.keywordSymbols', 'workspace symbols'],
        ['components.RepositoryDictationVocabularySection.keywordTools', 'voxt voltip']
      ],
      t
    )
  }
}

export function RepositoryDictationVocabularySection({
  repo,
  updateRepo,
  forceVisible = false
}: {
  repo: Repo
  updateRepo: (
    repoId: string,
    updates: Pick<Repo, 'dictationVocabularySharing'>
  ) => void | Promise<boolean>
  forceVisible?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getRepositoryDictationVocabularySearchEntry(t)
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const checked = repo.dictationVocabularySharing === true

  const handleToggle = (next: boolean): void => {
    setSaveFailed(false)
    setSaving(true)
    void Promise.resolve(updateRepo(repo.id, { dictationVocabularySharing: next }))
      .then((saved) => setSaveFailed(saved === false))
      .catch(() => setSaveFailed(true))
      .finally(() => setSaving(false))
  }

  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={[repo.displayName, ...(entry.keywords ?? [])]}
      forceVisible={forceVisible}
    >
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={checked}
        disabled={saving}
        onChange={handleToggle}
        note={
          saveFailed ? (
            <p role="alert" className="text-xs text-destructive">
              {t(
                'components.RepositoryDictationVocabularySection.saveFailed',
                "Couldn't save dictation vocabulary sharing. The Orca on this project's host may need an update."
              )}
            </p>
          ) : null
        }
      />
    </SearchableSetting>
  )
}
