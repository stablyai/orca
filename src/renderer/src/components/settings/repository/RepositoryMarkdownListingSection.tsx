import { useId, useState } from 'react'
import type { Repo } from '#shared/repository/repo-types'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import {
  MAX_EXCLUDE_PATH_PREFIX_CHARS,
  MAX_EXCLUDE_PATH_PREFIXES,
  normalizeExcludePathPrefixes
} from '#shared/quick-open/quick-open-filter'
import { errorMessage } from '#shared/errors/error-message'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'
import { Button } from '../../ui/button'
import { useFieldError } from '../../ui/field-error'
import { Label } from '../../ui/label'
import { Textarea } from '../../ui/textarea'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'

export function getRepositoryMarkdownListingSearchEntry(t: Translate = translate) {
  return {
    title: t('settings.repositoryMarkdownListing.title', 'Markdown documents'),
    description: t(
      'settings.repositoryMarkdownListing.description',
      'Paths left out of the Markdown document listing that link completion and wiki links use.'
    ),
    keywords: searchKeywords(
      [
        [
          'settings.repositoryMarkdownListing.keywords',
          'markdown link completion documents exclude excluded folders listing too large'
        ]
      ],
      t
    )
  }
}

export function RepositoryMarkdownListingSection({
  repo,
  updateRepo,
  forceVisible = false
}: {
  repo: Repo
  forceVisible?: boolean
  updateRepo: (
    repoId: string,
    updates: Pick<Repo, 'markdownExcludedPaths'>
  ) => void | Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const pathsId = useId()
  const saved = repo.markdownExcludedPaths?.join('\n') ?? ''
  const [source, setSource] = useState(saved)
  const [text, setText] = useState(saved)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const field = useFieldError(error || null)
  if (source !== saved) {
    setSource(saved)
    setText(saved)
  }
  const entry = getRepositoryMarkdownListingSearchEntry(t)

  const save = async (): Promise<void> => {
    const lines = text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    // A pasted absolute path under the project becomes relative; the root itself becomes '' and is refused.
    const relative = lines.map((line) => relativePathInsideRoot(repo.path, line) ?? line)
    const usable = relative.map((line) => normalizeExcludePathPrefixes([line]))
    const invalid = lines.filter((_, index) => usable[index].length === 0)
    if (invalid.length > 0) {
      setError(
        t(
          'settings.repositoryMarkdownListing.unusablePaths',
          'These paths cannot be used: {{paths}}',
          { paths: invalid.join(', ') }
        )
      )
      return
    }
    // The normalizer stops at its limits, so a shorter list than the lines give means one was hit.
    const paths = normalizeExcludePathPrefixes(relative)
    if (paths.length < new Set(usable.flat()).size) {
      setError(
        t(
          'settings.repositoryMarkdownListing.tooMany',
          'At most {{max}} paths and {{chars}} characters in all; some characters, such as quotes, count extra.',
          { max: MAX_EXCLUDE_PATH_PREFIXES, chars: MAX_EXCLUDE_PATH_PREFIX_CHARS }
        )
      )
      return
    }
    setText(paths.join('\n'))
    setSaving(true)
    setError('')
    try {
      if ((await updateRepo(repo.id, { markdownExcludedPaths: paths })) === false) {
        setError(
          t('settings.repositoryMarkdownListing.saveFailed', 'Could not save excluded paths.')
        )
      }
    } catch (reason) {
      setError(errorMessage(reason))
    }
    setSaving(false)
  }

  return (
    <SearchableSetting {...entry} forceVisible={forceVisible}>
      <SettingsGroup title={entry.title} description={entry.description}>
        <form
          className="space-y-4 py-4"
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={pathsId}>
              {t('settings.repositoryMarkdownListing.paths', 'Excluded paths (one per line)')}
            </Label>
            <Textarea
              id={pathsId}
              value={text}
              onChange={(event) => setText(event.target.value)}
              variant="code"
              rows={3}
              disabled={saving}
              {...field.props}
            />
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.repositoryMarkdownListing.pathsHelp',
                'Paths relative to the project root, one per line, such as vendor or docs/archive. A leading slash is dropped, as in an ignore file. Wildcards are not expanded. Markdown files at or under these paths leave link completion and wiki link lookup, so wiki links into them stop resolving. A path that matches nothing changes nothing.'
              )}
            </p>
          </div>
          {field.hint}
          <Button type="submit" size="sm" disabled={text === saved || saving}>
            {saving
              ? t('settings.repositoryMarkdownListing.saving', 'Saving…')
              : t('settings.repositoryMarkdownListing.save', 'Save excluded paths')}
          </Button>
        </form>
      </SettingsGroup>
    </SearchableSetting>
  )
}
