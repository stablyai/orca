import {
  GIT_COMMIT_IDENTITY_CHANGED_EVENT,
  type GitCommitIdentityPreview
} from '@/runtime/source-control/git/runtime-git-commit-identity'
import { useTranslate } from '@/i18n/use-translate'

export function CommitIdentityPreview({
  preview,
  onOpenSettings
}: {
  preview: GitCommitIdentityPreview | null
  onOpenSettings: () => void
}) {
  const t = useTranslate()
  if (!preview) {
    return null
  }

  if (preview.status === 'missing') {
    return (
      <div
        data-testid="commit-identity-missing"
        role="status"
        className="mt-1 text-2xs text-status-warning-text"
      >
        {t(
          'auto.components.right.sidebar.source.control.commit.identity.missingNotice',
          'Commit identity is missing.'
        )}{' '}
        <button
          type="button"
          className="underline underline-offset-2 hover:text-foreground"
          onClick={onOpenSettings}
        >
          {t(
            'auto.components.right.sidebar.source.control.commit.identity.setIdentity',
            'Set identity'
          )}
        </button>
        {' · '}
        <button
          type="button"
          className="underline underline-offset-2 hover:text-foreground"
          onClick={() => window.dispatchEvent(new Event(GIT_COMMIT_IDENTITY_CHANGED_EVENT))}
        >
          {t('auto.components.right.sidebar.source.control.commit.identity.retry', 'Retry')}
        </button>
      </div>
    )
  }

  if (preview.status === 'unavailable') {
    return (
      <p
        data-testid="commit-identity-unavailable"
        role="status"
        className="mt-1 text-2xs text-muted-foreground"
      >
        {t(
          'auto.components.right.sidebar.source.control.commit.identity.unavailable',
          'Commit identity could not be checked. Git will validate it when you commit.'
        )}
      </p>
    )
  }

  const author = `${preview.author.name} <${preview.author.email}>`
  const committer = `${preview.committer.name} <${preview.committer.email}>`
  const sameIdentity = author === committer
  return (
    <button
      type="button"
      data-testid="commit-identity-ready"
      className="mt-1 block w-full min-w-0 text-left text-2xs text-muted-foreground hover:text-foreground"
      onClick={onOpenSettings}
      title={t(
        'auto.components.right.sidebar.source.control.commit.identity.changeIdentity',
        'Change project commit identity'
      )}
    >
      {sameIdentity ? (
        <span className="block break-words">
          {t('auto.components.right.sidebar.source.control.commit.identity.commitAs', 'Commit as')}:{' '}
          {author}
        </span>
      ) : (
        <>
          <span className="block break-words">
            {t('auto.components.right.sidebar.source.control.commit.identity.author', 'Author')}:{' '}
            {author}
          </span>
          <span className="block break-words">
            {t(
              'auto.components.right.sidebar.source.control.commit.identity.committer',
              'Committer'
            )}
            : {committer}
          </span>
        </>
      )}
    </button>
  )
}
