import { useId, useState } from 'react'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  DEFAULT_FORMATTER_INCLUDE,
  editorFormatterSchema
} from '../../../../../shared/editor/formatting/editor-formatter'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Textarea } from '../../ui/textarea'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'

export function getRepositoryFormatterSearchEntry(t: Translate = translate) {
  return {
    title: t('settings.repositoryFormatter.710343e374', 'Formatter command'),
    description: t(
      'settings.repositoryFormatter.description',
      'Use this project’s formatter for Format on Save.'
    ),
    keywords: searchKeywords(
      [['settings.editorFormatOnSave.keywords', 'formatter format on save prettier biome gofmt']],
      t
    )
  }
}

export function RepositoryFormatterSection({
  repo,
  updateRepo,
  forceVisible = false
}: {
  repo: Repo
  forceVisible?: boolean
  updateRepo: (repoId: string, updates: Pick<Repo, 'editorFormatter'>) => void | Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const commandId = useId()
  const includeId = useId()
  const sourceKey = JSON.stringify(repo.editorFormatter)
  const [source, setSource] = useState(sourceKey)
  const [command, setCommand] = useState(repo.editorFormatter?.command ?? '')
  const [include, setInclude] = useState(
    repo.editorFormatter?.include.join('\n') ?? DEFAULT_FORMATTER_INCLUDE
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  if (source !== sourceKey) {
    setSource(sourceKey)
    setCommand(repo.editorFormatter?.command ?? '')
    setInclude(repo.editorFormatter?.include.join('\n') ?? DEFAULT_FORMATTER_INCLUDE)
  }
  const entry = getRepositoryFormatterSearchEntry(t)
  const changed =
    command !== (repo.editorFormatter?.command ?? '') ||
    include !== (repo.editorFormatter?.include.join('\n') ?? DEFAULT_FORMATTER_INCLUDE)

  const save = async (): Promise<void> => {
    setSaving(true)
    setError('')
    try {
      const editorFormatter = editorFormatterSchema.parse({
        command: command.trim(),
        include: include
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
      })
      const saved = await updateRepo(repo.id, { editorFormatter })
      if (saved === false) {
        setError(t('settings.repositoryFormatter.saveFailed', 'Could not save formatter settings.'))
      }
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setSaving(false)
    }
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
          onKeyDown={(event) => {
            if (event.key === 'Escape' && changed) {
              // Settings closes on an Escape nothing has handled.
              event.preventDefault()
            }
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={commandId}>
              {t('settings.repositoryFormatter.command', 'Command')}
            </Label>
            <Input
              id={commandId}
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              placeholder={t(
                'settings.repositoryFormatter.placeholder',
                'npx --no-install prettier --stdin-filepath "${file}"'
              )}
              variant="code"
              disabled={saving}
              aria-invalid={Boolean(error)}
            />
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.repositoryFormatter.commandHelp',
                'Run in the workspace root on the file’s host without a shell. Read stdin and print only formatted text to stdout. Use ${file} or ${relativeFile} for paths. Never use --write. Leave blank to disable.'
              )}
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor={includeId}>
              {t('settings.repositoryFormatter.include', 'Include globs (one per line)')}
            </Label>
            <Textarea
              id={includeId}
              value={include}
              onChange={(event) => setInclude(event.target.value)}
              variant="code"
              rows={2}
              disabled={saving}
            />
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.repositoryFormatter.includeHelp',
                'Only matching paths are formatted. Globs start at the workspace root. List hidden paths explicitly (e.g. .github/**/*.yml). Enable Format on save in Editor.'
              )}
            </p>
          </div>
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          <Button type="submit" size="sm" disabled={!changed || saving}>
            {saving
              ? t('settings.repositoryFormatter.saving', 'Saving…')
              : t('settings.repositoryFormatter.save', 'Save formatter')}
          </Button>
        </form>
      </SettingsGroup>
    </SearchableSetting>
  )
}
