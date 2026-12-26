import type { Repo } from '../../../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { isProjectGroupHookTrustKey } from '../../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getRepositoryHookScriptDescription(
  repo: Pick<Repo, 'kind' | 'displayName'>,
  hook: 'setup' | 'archive',
  t: Translate
): string {
  if (hook === 'setup') {
    return isFolderRepo(repo)
      ? t(
          'components.settings.RepositoryHooksSection.folderSetupDescription',
          'Local and shared scripts that run after a new workspace is created.'
        )
      : t(
          'auto.components.settings.RepositoryHooksSection.30d555acd2',
          'Local and shared scripts that run after a new worktree is created.'
        )
  }
  return isFolderRepo(repo)
    ? t(
        'components.settings.RepositoryHooksSection.folderArchiveDescription',
        'Local and shared scripts that run before a workspace is removed.'
      )
    : t(
        'auto.components.settings.RepositoryHooksSection.b91a0f297d',
        'Local and shared scripts that run before a worktree is archived.'
      )
}

export function getRepositoryGitHooksSearchParts(
  repo: Pick<Repo, 'kind' | 'displayName'> & Partial<Pick<Repo, 'id'>>,
  t: Translate = translate
) {
  return {
    orcaYamlApproval: {
      title: t(
        'components.settings.RepositoryHooksSection.orcaYamlApprovalTitle',
        'orca.yaml scripts'
      ),
      description: t(
        'components.settings.RepositoryHooksSection.orcaYamlApprovalDescription',
        'Approve shared repository scripts to run without prompting.'
      ),
      keywords: searchKeywords(
        [
          repo.displayName,
          ['auto.components.settings.repository.search.603c68b68c', 'orca.yaml'],
          ['components.settings.RepositoryHooksSection.keywordApprove', 'approve'],
          ['components.settings.RepositoryHooksSection.keywordApproval', 'approval'],
          ['components.settings.RepositoryHooksSection.keywordTrust', 'trust'],
          ['components.settings.RepositoryHooksSection.keywordRevoke', 'revoke'],
          [
            'auto.components.settings.repository.search.8655e3387b',
            'hooks',
            { aliases: ['scripts'] }
          ]
        ],
        t
      )
    },
    setup: {
      title: t('auto.components.settings.repository.search.810b9f4106', 'Setup script'),
      description: getRepositoryHookScriptDescription(repo, 'setup', t),
      keywords: searchKeywords(
        [
          repo.displayName,
          ['auto.components.settings.repository.search.8655e3387b', 'hooks'],
          ['auto.components.settings.repository.search.5590388dfa', 'setup'],
          ['auto.components.settings.repository.search.0432d2fb7c', 'local'],
          ['auto.components.settings.repository.search.a31b43a7f8', 'setup script'],
          ['auto.components.settings.repository.search.491b05d6e6', 'setup command'],
          ['auto.components.settings.repository.search.6b80f7d3c8', 'local settings scripts'],
          ['auto.components.settings.repository.search.9cad92fe77', 'orca.yaml hooks'],
          ['auto.components.settings.repository.search.bf460fded8', 'yaml']
        ],
        t
      )
    },
    archive: {
      title: t('auto.components.settings.repository.search.1617bc353d', 'Archive script'),
      description: getRepositoryHookScriptDescription(repo, 'archive', t),
      keywords: searchKeywords(
        [
          repo.displayName,
          ['auto.components.settings.repository.search.8655e3387b', 'hooks'],
          ['auto.components.settings.repository.search.4c17787d7b', 'archive'],
          ['auto.components.settings.repository.search.0432d2fb7c', 'local'],
          ['auto.components.settings.repository.search.fbfd2386e8', 'archive script'],
          ['auto.components.settings.repository.search.a1a4c51d58', 'archive command'],
          ['auto.components.settings.repository.search.6b80f7d3c8', 'local settings scripts'],
          ['auto.components.settings.repository.search.9cad92fe77', 'orca.yaml hooks'],
          ['auto.components.settings.repository.search.bf460fded8', 'yaml']
        ],
        t
      )
    },
    advanced: {
      title: t('auto.components.settings.repository.search.cc11699c3d', 'Advanced'),
      description: t(
        'auto.components.settings.repository.search.d141897c90',
        'Command source and orca.yaml details.'
      ),
      keywords: searchKeywords(
        [
          repo.displayName,
          ['auto.components.settings.repository.search.19f58d6d89', 'advanced'],
          ['auto.components.settings.repository.search.ed269fad69', 'command source'],
          ['auto.components.settings.repository.search.0432d2fb7c', 'local'],
          ['auto.components.settings.repository.search.603c68b68c', 'orca.yaml'],
          ['auto.components.settings.repository.search.fcb8fa8144', 'shared'],
          ['auto.components.settings.repository.search.1d90a6cfbb', 'both'],
          ['auto.components.settings.repository.search.f1e1bfa89f', 'source'],
          ['auto.components.settings.repository.search.5e9445bbfd', 'authoritative']
        ],
        t
      )
    },
    whenToRunSetup: {
      title: t('auto.components.settings.repository.search.cedbe6c02c', 'When to run setup'),
      description: t(
        'auto.components.settings.repository.search.c00a549e03',
        'Choose the default behavior when a setup script is available.'
      ),
      keywords: searchKeywords(
        [
          repo.displayName,
          ['auto.components.settings.repository.search.5590388dfa', 'setup'],
          ['auto.components.settings.repository.search.f9d84b7971', 'setup run policy'],
          [
            'auto.components.settings.repository.search.waitForSetupBeforeAgent',
            'wait for setup before starting agent'
          ],
          [
            'auto.components.settings.RepositoryHooksSection.waitForSetupBeforeAgent',
            'Wait for setup to complete before starting agent'
          ],
          ['auto.components.settings.repository.search.80c490b012', 'ask'],
          ['auto.components.settings.repository.search.a69c5cbe90', 'run by default'],
          ['auto.components.settings.repository.search.c5e8bdbcbb', 'skip by default']
        ],
        t
      )
    },
    githubIssueCommand: {
      title: t(
        'auto.components.settings.repository.search.aced2fc1be',
        'Custom GitHub issue command'
      ),
      description: t(
        'auto.components.settings.repository.search.d42d1e49c0',
        'File-based linked-issue command configured via orca.yaml and optional local override.'
      ),
      keywords: searchKeywords(
        [
          repo.displayName,
          ['auto.components.settings.repository.search.2011a6a4f2', 'github issue command'],
          ['auto.components.settings.repository.search.66b584bd6c', 'issue command'],
          ['auto.components.settings.repository.search.ec70364df2', 'workflow'],
          ['auto.components.settings.commit.message.ai.search.3766941527', 'agent'],
          ['auto.components.settings.repository.search.9dc60d7f6d', 'github'],
          ['auto.components.settings.repository.search.603c68b68c', 'orca.yaml'],
          ['auto.components.settings.repository.search.bc7e504b8e', '.orca/issue-command']
        ],
        t
      )
    },
    reviewCommand: {
      title: t(
        'auto.components.settings.RepositoryHooksSection.reviewCommandTitle',
        'Custom review command'
      ),
      description: t(
        'auto.components.settings.RepositoryHooksSection.reviewCommandOverrideDescription',
        'Optional per-user override for the linked pull or merge request prompt.'
      ),
      keywords: searchKeywords(
        [
          repo.displayName,
          ['auto.components.settings.repository.search.reviewCommand', 'review command'],
          ['auto.components.settings.repository.search.pullRequestCommand', 'pull request command'],
          [
            'auto.components.settings.repository.search.mergeRequestCommand',
            'merge request command'
          ],
          ['auto.components.settings.commit.message.ai.search.3766941527', 'agent'],
          ['auto.components.settings.repository.search.603c68b68c', 'orca.yaml'],
          ['auto.components.settings.repository.search.reviewCommandFile', '.orca/review-command']
        ],
        t
      )
    }
  } satisfies Record<string, SettingsSearchEntry>
}

export function getRepositoryGitHooksSearchEntries(
  repo: Pick<Repo, 'kind' | 'displayName'> & Partial<Pick<Repo, 'id'>>,
  t: Translate = translate,
  options: { showArchive?: boolean } = {}
): SettingsSearchEntry[] {
  const parts = getRepositoryGitHooksSearchParts(repo, t)
  return [
    ...(repo.id && isProjectGroupHookTrustKey(repo.id) ? [] : [parts.orcaYamlApproval]),
    parts.setup,
    ...(options.showArchive === false ? [] : [parts.archive]),
    parts.advanced,
    parts.whenToRunSetup,
    ...(isFolderRepo(repo) ? [] : [parts.githubIssueCommand, parts.reviewCommand])
  ]
}
