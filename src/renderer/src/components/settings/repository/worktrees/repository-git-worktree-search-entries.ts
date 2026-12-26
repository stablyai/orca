import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

function getRepositoryGitWorktreeSearchParts(repo: Repo, t: Translate = translate) {
  const entries = {
    externalWorktrees: {
      title: t(
        'auto.components.settings.repository.search.externalWorktrees',
        'External worktrees'
      ),
      description: t(
        'auto.components.settings.repository.search.externalWorktreesDescription',
        'Override whether worktrees created outside Orca appear for this project.'
      ),
      keywords: searchKeywords(
        [
          repo.displayName,
          [
            'auto.components.settings.repository.search.external',
            'external',
            { aliases: ['non-Orca'] }
          ],
          ['auto.components.settings.repository.search.visibility', 'visibility'],
          ['auto.components.settings.repository.search.sidebar', 'sidebar']
        ],
        t
      )
    },
    base: {
      title: t('auto.components.settings.repository.search.88d466b2e3', 'Default worktree base'),
      description: t(
        'auto.components.settings.repository.search.f571081ec4',
        'Default base branch or ref when creating worktrees.'
      ),
      keywords: searchKeywords(
        [
          repo.displayName,
          ['auto.components.settings.repository.search.f41cef5083', 'base ref'],
          ['auto.components.settings.repository.search.9811f3d152', 'branch']
        ],
        t
      )
    },
    location: {
      title: t('auto.components.settings.repository.search.2e216fbad2', 'Worktree location'),
      description: t(
        'auto.components.settings.repository.search.cd33a5525e',
        'Project-specific directory for new worktrees.'
      ),
      keywords: searchKeywords(
        [
          repo.displayName,
          ['auto.components.settings.repository.search.f3e6dee5fe', 'worktree path'],
          ['auto.components.settings.repository.search.a325a89dff', 'workspace path'],
          ['auto.components.settings.repository.search.1ff4f12c0c', 'directory'],
          ['auto.components.settings.repository.search.58d8bca414', 'relative'],
          ['auto.components.settings.repository.search.4733ec2395', '../worktrees']
        ],
        t
      )
    },
    nestWorkspaces: {
      title: t('settings.general.folder.perProject', 'Folder per project'),
      description: t(
        'auto.components.settings.repository.search.folderPerProjectDescription',
        'Create worktrees for this project inside a repo-named subfolder.'
      ),
      keywords: searchKeywords(
        [
          repo.displayName,
          ['auto.components.settings.repository.search.f3e6dee5fe', 'worktree path'],
          ['auto.components.settings.repository.search.1ff4f12c0c', 'directory'],
          ['auto.components.settings.repository.search.nest', 'nest', { aliases: ['nested'] }]
        ],
        t
      )
    },
    sparsePresets: {
      title: t('auto.components.settings.repository.search.355868ac19', 'Sparse checkout presets'),
      description: t(
        'auto.components.settings.repository.search.90a331fd68',
        'Saved directory sets for sparse worktree creation.'
      ),
      keywords: searchKeywords(
        [
          repo.displayName,
          ['auto.components.settings.repository.search.4f3c0230c2', 'sparse'],
          ['auto.components.settings.repository.search.aa42616e3d', 'checkout'],
          ['auto.components.settings.repository.search.095fca94fe', 'preset'],
          ['auto.components.settings.repository.search.9f5ae26ccd', 'presets'],
          ['auto.components.settings.repository.search.1ff4f12c0c', 'directory'],
          ['auto.components.settings.repository.search.4e2529722c', 'directories'],
          ['auto.components.settings.repository.search.4b9a18a56d', 'monorepo']
        ],
        t
      )
    },
    sharedPaths: {
      title: t('auto.components.settings.repository.search.ea22e2187e', 'Worktree shared paths'),
      description: t(
        'auto.components.settings.repository.search.ed885e589f',
        'Paths to materialize from the primary checkout into newly created worktrees.'
      ),
      keywords: searchKeywords(
        [
          repo.displayName,
          ['auto.components.settings.repository.search.apfs', 'apfs'],
          ['auto.components.settings.repository.search.clone', 'clone'],
          ['auto.components.settings.repository.search.copy', 'copy'],
          ['auto.components.settings.repository.search.c06adcf136', 'symlink'],
          ['auto.components.settings.repository.search.7e228fc439', 'symlinks'],
          ['auto.components.settings.repository.search.f1c53f2820', 'worktree'],
          ['auto.components.settings.repository.search.3c180a251c', 'link'],
          ['auto.components.settings.repository.search.fcb8fa8144', 'shared'],
          ['auto.components.settings.repository.search.0a3a582794', 'env'],
          ['auto.components.settings.repository.search.84da7fa2d7', 'node_modules']
        ],
        t
      )
    }
  } satisfies Record<string, SettingsSearchEntry>
  return entries
}

export function getRepositoryGitWorktreeSearchEntries(
  repo: Repo,
  t: Translate = translate
): SettingsSearchEntry[] {
  const entries = getRepositoryGitWorktreeSearchParts(repo, t)
  return [
    entries.externalWorktrees,
    entries.base,
    entries.location,
    entries.nestWorkspaces,
    entries.sparsePresets,
    entries.sharedPaths
  ]
}

export function getRepositoryGitWorktreeSearchMetadata(repo: Repo, t: Translate = translate) {
  const entries = getRepositoryGitWorktreeSearchParts(repo, t)
  return {
    identity: [entries.externalWorktrees, entries.base, entries.location],
    nestWorkspaces: [entries.nestWorkspaces],
    sparsePresets: [entries.sparsePresets],
    sharedPaths: [entries.sharedPaths]
  }
}
