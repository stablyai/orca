import { useId } from 'react'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { matchesSettingsSearch } from '../../search/settings-search'
import { searchKeywords } from '../../search/settings-search-keywords'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { getRepositoryGitCommitIdentitySectionId } from '../repository-settings-targets'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { useRepositoryGitCommitIdentity } from './use-repository-git-commit-identity'

export function getRepositoryGitCommitIdentitySearchEntry(repo: Repo, t: Translate = translate) {
  return {
    title: t('settings.commitIdentity.title', 'Git commit identity'),
    description: t(
      'settings.commitIdentity.description',
      'Set the default commit identity for this repository and its worktrees. Leave both fields blank to use Git defaults.'
    ),
    keywords: searchKeywords(
      [
        repo.displayName,
        repo.path,
        { key: 'settings.commitIdentity.keywordAuthor', fallback: 'git author' },
        { key: 'settings.commitIdentity.keywordCommitter', fallback: 'git committer' },
        { key: 'settings.commitIdentity.keywordName', fallback: 'user.name' },
        { key: 'settings.commitIdentity.keywordEmail', fallback: 'user.email' }
      ],
      t
    )
  }
}

export function RepositoryGitCommitIdentitySection({
  repo,
  forceVisible = false
}: {
  repo: Repo
  forceVisible?: boolean
}): React.JSX.Element {
  const targetKey = `${getRepoExecutionHostId(repo)}:${repo.id}:${repo.path}:${repo.connectionId ?? ''}`
  return (
    <RepositoryGitCommitIdentityBody
      key={targetKey}
      repo={repo}
      forceVisible={forceVisible}
      targetKey={targetKey}
    />
  )
}

function RepositoryGitCommitIdentityBody({
  repo,
  forceVisible,
  targetKey
}: {
  repo: Repo
  forceVisible: boolean
  targetKey: string
}): React.JSX.Element {
  const t = useTranslate()
  const nameId = useId()
  const emailId = useId()
  const errorId = useId()
  const conflictId = useId()
  const entry = getRepositoryGitCommitIdentitySearchEntry(repo, t)
  const searchQuery = useAppStore((state) => state.settingsSearchQuery)
  const visible = forceVisible || matchesSettingsSearch(searchQuery, entry)
  const {
    identity,
    draft,
    loading,
    loadError,
    error,
    conflict,
    conflictMessage,
    reloading,
    saving,
    retryRead,
    setDraftValue,
    requestSave,
    reload
  } = useRepositoryGitCommitIdentity(repo, targetKey, visible, t)

  return (
    <SearchableSetting
      {...entry}
      id={getRepositoryGitCommitIdentitySectionId(repo.id)}
      forceVisible={forceVisible}
      className="space-y-3 py-3"
    >
      <div className="space-y-1">
        <h4 className="text-sm font-semibold">{entry.title}</h4>
        <p className="text-xs text-muted-foreground">{entry.description}</p>
      </div>

      <div
        className="grid gap-3 sm:grid-cols-2"
        onBlurCapture={(event) => {
          if (
            !conflict &&
            (!(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget))
          ) {
            requestSave()
          }
        }}
        onKeyDownCapture={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault()
            requestSave(true)
          }
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor={nameId} variant="settings">
            {t('settings.commitIdentity.name', 'Commit name')}
          </Label>
          <Input
            id={nameId}
            value={draft.name}
            placeholder={
              identity?.local.name === null ? (identity.effective.name ?? undefined) : undefined
            }
            disabled={!identity || reloading}
            autoComplete="off"
            aria-invalid={Boolean(error) || conflict}
            aria-describedby={conflict ? conflictId : error ? errorId : undefined}
            onChange={(event) => setDraftValue('name', event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={emailId} variant="settings">
            {t('settings.commitIdentity.email', 'Commit email')}
          </Label>
          <Input
            id={emailId}
            value={draft.email}
            inputMode="email"
            placeholder={
              identity?.local.email === null ? (identity.effective.email ?? undefined) : undefined
            }
            disabled={!identity || reloading}
            autoComplete="off"
            aria-invalid={Boolean(error) || conflict}
            aria-describedby={conflict ? conflictId : error ? errorId : undefined}
            onChange={(event) => setDraftValue('email', event.target.value)}
          />
        </div>
      </div>

      {loading || saving ? (
        <p role="status" className="text-xs text-muted-foreground">
          {loading
            ? t('settings.commitIdentity.loading', 'Reading Git identity…')
            : t('settings.commitIdentity.saving', 'Saving…')}
        </p>
      ) : null}
      {loadError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-xs text-destructive">
            {loadError}
          </p>
          {!conflict ? (
            <Button type="button" variant="outline" size="sm" onClick={retryRead}>
              {t('settings.commitIdentity.retry', 'Retry')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {conflict && conflictMessage ? (
        <div className="flex flex-wrap items-center gap-2">
          <p id={conflictId} role="alert" className="text-xs text-destructive">
            {conflictMessage}
          </p>
          <Button type="button" variant="outline" size="sm" disabled={reloading} onClick={reload}>
            {reloading
              ? t('settings.commitIdentity.reloading', 'Reloading…')
              : t('settings.commitIdentity.reload', 'Reload')}
          </Button>
        </div>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </SearchableSetting>
  )
}
