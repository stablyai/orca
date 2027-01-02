import type { Repo } from '#shared/repository/repo-types'
import { getRepositoryPresenceSearchEntries } from './repository-project-presence-search'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { showsProjectRuntimeSetting } from './runtime/project-runtime-setting-visibility'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'
import { getRepositoryGitAuthorSearchEntries } from './source-control/repository-git-author-search-entries'
import { getRepositoryMcpConfigSearchEntries } from './mcp/mcp-config-search'
import { getRepositoryGitHooksSearchEntries } from './hooks/repository-git-hooks-search-entries'
import {
  getRepositoryGitWorktreeSearchEntries,
  getRepositoryGitWorktreeSearchMetadata
} from './worktrees/repository-git-worktree-search-entries'
import { getRepositoryFormatterSearchEntry } from './RepositoryFormatterSection'
import { getRepositoryAgentTrustSearchEntry } from './RepositoryAgentTrustSection'
import { getRepositoryBrowserProfileSearchEntry } from './RepositoryBrowserProfileSection'
import { getRepositoryDictationVocabularySearchEntry } from './RepositoryDictationVocabularySection'
import {
  getProjectEnvVarsSearchEntry,
  getProjectMembersSearchEntry,
  getProjectSecretProvidersSearchEntry,
  getProjectSecretsSearchEntry
} from './project/project-configuration-search-entries'
import { getRepositoryWorkspaceCleanupSearchEntries } from './workspace-cleanup/repository-workspace-cleanup-search'

type RepositoryPaneSearchOptions = {
  isLocalWindowsProject?: boolean
  windowsRuntimeSupported?: boolean
}

function getRepositorySearchParts(
  repo: Repo,
  options: RepositoryPaneSearchOptions = {},
  t: Translate = translate
) {
  const isFolder = isFolderRepo(repo)
  const isLocalWindowsProject =
    options.isLocalWindowsProject ??
    showsProjectRuntimeSetting(repo, Boolean(options.windowsRuntimeSupported))

  const jira = {
    title: t('components.RepositoryJiraProjectSection.title', 'Default Jira project'),
    description: t(
      'components.RepositoryJiraProjectSection.description',
      'Default Jira project for Tasks and issue selection. Override per worktree.'
    ),
    keywords: searchKeywords(
      [
        repo.displayName,
        ['components.RepositoryJiraProjectSection.keywordJira', 'jira'],
        ['components.RepositoryJiraProjectSection.keywordDefaultProject', 'default project'],
        ['components.RepositoryJiraProjectSection.keywordIssuePicker', 'issue picker']
      ],
      t
    )
  }
  const displayName = {
    title: t('auto.components.settings.repository.search.7f380f89ea', 'Display name'),
    description: t(
      'auto.components.settings.repository.search.883aad2801',
      'Project-specific display details for the sidebar and tabs.'
    ),
    keywords: searchKeywords(
      [
        repo.displayName,
        repo.path,
        ['auto.components.settings.repository.search.92af66c7ce', 'project name'],
        ['auto.components.settings.repository.search.cd73b976d7', 'repository name']
      ],
      t
    )
  }
  const icon = {
    title: t('auto.components.settings.repository.search.0fe07b9e90', 'Project icon'),
    description: t(
      'auto.components.settings.repository.search.a1f3a2bd47',
      'Project icon and color used in the sidebar and tabs.'
    ),
    keywords: searchKeywords(
      [
        repo.displayName,
        ['auto.components.settings.repository.search.6438a94c63', 'project icon'],
        ['auto.components.settings.repository.search.b2546efab5', 'repository icon'],
        ['auto.components.settings.repository.search.8d045419b1', 'color'],
        ['auto.components.settings.repository.search.6d8de2f090', 'hex'],
        ['auto.components.settings.repository.search.c1075178cf', 'badge'],
        ['auto.components.settings.repository.search.cb4b4de666', 'avatar'],
        ['auto.components.settings.repository.search.9dc60d7f6d', 'github'],
        ['auto.components.settings.repository.search.1e73e840ff', 'emoji'],
        ['auto.components.settings.repository.search.27733eb6c1', 'favicon']
      ],
      t
    )
  }
  const github = !isFolder
    ? {
        title: t('auto.components.settings.repository.search.eefc3e51ef', 'GitHub account'),
        description: t(
          'auto.components.settings.repository.search.githubAccountDescription',
          'Bind a keyring gh login for this project’s GitHub API calls.'
        ),
        keywords: searchKeywords(
          [
            repo.displayName,
            ['auto.components.settings.repository.search.9dc60d7f6d', 'github'],
            ['auto.components.settings.repository.search.githubAccountKeyword', 'github account'],
            ['auto.components.settings.repository.search.ghAccount', 'gh account'],
            ['auto.components.settings.repository.search.login', 'login'],
            ['auto.components.settings.repository.search.token', 'token']
          ],
          t
        )
      }
    : undefined
  const fork =
    repo.upstream && !isFolder
      ? {
          title: t('auto.components.settings.repository.search.f94afd4078', 'Keep fork up to date'),
          description: t(
            'auto.components.settings.repository.search.keepForkUpToDateDescription',
            'Safely fast-forward this fork from upstream.'
          ),
          keywords: searchKeywords(
            [
              repo.displayName,
              repo.upstream.owner,
              repo.upstream.repo,
              ['auto.components.settings.repository.search.fork', 'fork'],
              ['auto.components.settings.repository.search.upstream', 'upstream'],
              ['auto.components.settings.repository.search.syncFork', 'sync fork'],
              ['auto.components.settings.repository.search.fastForward', 'fast-forward'],
              ['auto.components.settings.repository.search.behindUpstream', 'behind upstream'],
              ['auto.components.settings.repository.search.origin', 'origin'],
              ['auto.components.settings.repository.search.defaultBranch', 'default branch']
            ],
            t
          )
        }
      : undefined
  const projectRuntime = !isLocalWindowsProject
    ? undefined
    : {
        title: t('auto.components.settings.repository.search.7a89e2dc09', 'Project runtime'),
        description: t(
          'settings.repository.projectRuntimeWhere',
          'Choose where this project’s terminals and agents run.'
        ),
        keywords: searchKeywords(
          [
            repo.displayName,
            ['auto.components.settings.repository.search.runtime', 'runtime'],
            ['auto.components.settings.repository.search.execution', 'execution'],
            ['auto.components.settings.repository.search.windowsHost', 'windows host'],
            ['auto.components.settings.repository.search.wsl', 'wsl'],
            ['auto.components.settings.repository.search.distro', 'distro'],
            ['auto.components.settings.repository.search.agentRuntime', 'agent runtime'],
            ['auto.components.settings.repository.search.skillRuntime', 'skill runtime']
          ],
          t
        )
      }
  const { removeProject, sidebarVisibility } = getRepositoryPresenceSearchEntries(repo, t)
  return {
    agentTrust: getRepositoryAgentTrustSearchEntry(),
    browserProfile: getRepositoryBrowserProfileSearchEntry(t),
    dictationVocabularySharing: getRepositoryDictationVocabularySearchEntry(t),
    jira,
    displayName,
    icon,
    github,
    fork,
    projectRuntime,
    sidebarVisibility,
    removeProject,
    sourceControlAi: isFolder ? undefined : getRepositoryGitAuthorSearchEntries(repo, t),
    mcp: getRepositoryMcpConfigSearchEntries(repo, t),
    hooks: getRepositoryGitHooksSearchEntries(repo, t)
  }
}

export function getRepositoryPaneSearchEntries(
  repo: Repo,
  options: RepositoryPaneSearchOptions = {},
  t: Translate = translate
): SettingsSearchEntry[] {
  const parts = getRepositorySearchParts(repo, options, t)
  const entries: SettingsSearchEntry[] = []
  const add = (
    projectSubPage: NonNullable<SettingsSearchEntry['projectSubPage']>,
    ...items: (SettingsSearchEntry | undefined)[]
  ): void => {
    for (const item of items) {
      if (item) {
        entries.push({ ...item, projectSubPage })
      }
    }
  }
  add('worktrees', getRepositoryFormatterSearchEntry(t))
  add('agents', parts.agentTrust, parts.browserProfile)
  add('general', parts.jira, parts.dictationVocabularySharing, parts.displayName, parts.icon)
  add('members', getProjectMembersSearchEntry(t))
  add(
    'secrets',
    getProjectEnvVarsSearchEntry(t),
    getProjectSecretsSearchEntry(t),
    getProjectSecretProvidersSearchEntry(t)
  )
  add('source-control', parts.github, parts.fork)
  add('hosts', parts.projectRuntime)
  if (!isFolderRepo(repo)) {
    add('worktrees', ...getRepositoryGitWorktreeSearchEntries(repo, t))
    add('hooks', ...getRepositoryWorkspaceCleanupSearchEntries(repo, t))
  }
  add('general', parts.sidebarVisibility)
  entries.push(parts.removeProject)
  add('source-control', ...(parts.sourceControlAi ?? []))
  add('mcp', ...(parts.mcp ?? []))
  add('hooks', ...(parts.hooks ?? []))
  return entries
}

export function getRepositoryPaneSearchMetadata(
  repo: Repo,
  options: RepositoryPaneSearchOptions = {},
  t: Translate = translate
) {
  const parts = getRepositorySearchParts(repo, options, t)
  const worktrees = isFolderRepo(repo) ? undefined : getRepositoryGitWorktreeSearchMetadata(repo, t)
  const identity = [
    parts.agentTrust,
    parts.browserProfile,
    parts.dictationVocabularySharing,
    parts.jira,
    parts.displayName,
    parts.icon
  ]
  if (parts.github) {
    identity.push(parts.github)
  }
  if (parts.fork) {
    identity.push(parts.fork)
  }
  if (parts.projectRuntime) {
    identity.push(parts.projectRuntime)
  }
  if (worktrees) {
    identity.push(...worktrees.identity)
  }
  return {
    identity,
    removeProject: parts.removeProject,
    sidebarVisibility: parts.sidebarVisibility,
    projectRuntime: parts.projectRuntime ? [parts.projectRuntime] : [],
    sparsePresets: worktrees?.sparsePresets ?? [],
    sharedPaths: worktrees?.sharedPaths ?? [],
    sourceControlAi: parts.sourceControlAi ?? [],
    mcp: parts.mcp ?? [],
    hooks: parts.hooks ?? [],
    // Host setups has no indexed descriptor; keep its existing empty-query admission.
    hostSetups: [] satisfies SettingsSearchEntry[]
  }
}
