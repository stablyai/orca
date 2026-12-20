import type { Repo } from '../../../../../shared/repository/repo-types'
import { getRepositoryPresenceSearchEntries } from './repository-project-presence-search'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { showsProjectRuntimeSetting } from './runtime/project-runtime-setting-visibility'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '../search/settings-search-keywords'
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
  const translateSearchKeyword = searchKeywordTranslator(t)
  const isFolder = isFolderRepo(repo)
  const isLocalWindowsProject =
    options.isLocalWindowsProject ??
    showsProjectRuntimeSetting(repo, Boolean(options.windowsRuntimeSupported))

  const notion = {
    title: t('components.RepositoryNotionSection.title', 'Notion database'),
    description: t(
      'components.RepositoryNotionSection.description',
      'Notion database and field mapping for this project. Overrides the workspace default.'
    ),
    keywords: [
      repo.displayName,
      ...translateSearchKeyword('components.RepositoryNotionSection.keywordNotion', 'notion')
    ]
  }
  const jira = {
    title: t('components.RepositoryJiraProjectSection.title', 'Default Jira project'),
    description: t(
      'components.RepositoryJiraProjectSection.description',
      'Default Jira project for Tasks and issue selection. Override per worktree.'
    ),
    keywords: [
      repo.displayName,
      ...translateSearchKeyword('components.RepositoryJiraProjectSection.keywordJira', 'jira'),
      ...translateSearchKeyword(
        'components.RepositoryJiraProjectSection.keywordDefaultProject',
        'default project'
      ),
      ...translateSearchKeyword(
        'components.RepositoryJiraProjectSection.keywordIssuePicker',
        'issue picker'
      )
    ]
  }
  const displayName = {
    title: t('auto.components.settings.repository.search.7f380f89ea', 'Display name'),
    description: t(
      'auto.components.settings.repository.search.883aad2801',
      'Project-specific display details for the sidebar and tabs.'
    ),
    keywords: [
      repo.displayName,
      repo.path,
      ...translateSearchKeyword(
        'auto.components.settings.repository.search.92af66c7ce',
        'project name'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.repository.search.cd73b976d7',
        'repository name'
      )
    ]
  }
  const icon = {
    title: t('auto.components.settings.repository.search.0fe07b9e90', 'Project icon'),
    description: t(
      'auto.components.settings.repository.search.a1f3a2bd47',
      'Project icon and color used in the sidebar and tabs.'
    ),
    keywords: [
      repo.displayName,
      ...translateSearchKeyword(
        'auto.components.settings.repository.search.6438a94c63',
        'project icon'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.repository.search.b2546efab5',
        'repository icon'
      ),
      ...translateSearchKeyword('auto.components.settings.repository.search.8d045419b1', 'color'),
      ...translateSearchKeyword('auto.components.settings.repository.search.6d8de2f090', 'hex'),
      ...translateSearchKeyword('auto.components.settings.repository.search.c1075178cf', 'badge'),
      ...translateSearchKeyword('auto.components.settings.repository.search.cb4b4de666', 'avatar'),
      ...translateSearchKeyword('auto.components.settings.repository.search.9dc60d7f6d', 'github'),
      ...translateSearchKeyword('auto.components.settings.repository.search.1e73e840ff', 'emoji'),
      ...translateSearchKeyword('auto.components.settings.repository.search.27733eb6c1', 'favicon')
    ]
  }
  const github = !isFolder
    ? {
        title: t('auto.components.settings.repository.search.eefc3e51ef', 'GitHub account'),
        description: t(
          'auto.components.settings.repository.search.githubAccountDescription',
          'Bind a keyring gh login for this project’s GitHub API calls.'
        ),
        keywords: [
          repo.displayName,
          ...translateSearchKeyword(
            'auto.components.settings.repository.search.9dc60d7f6d',
            'github'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.repository.search.githubAccountKeyword',
            'github account'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.repository.search.ghAccount',
            'gh account'
          ),
          ...translateSearchKeyword('auto.components.settings.repository.search.login', 'login'),
          ...translateSearchKeyword('auto.components.settings.repository.search.token', 'token')
        ]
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
          keywords: [
            repo.displayName,
            repo.upstream.owner,
            repo.upstream.repo,
            ...translateSearchKeyword('auto.components.settings.repository.search.fork', 'fork'),
            ...translateSearchKeyword(
              'auto.components.settings.repository.search.upstream',
              'upstream'
            ),
            ...translateSearchKeyword(
              'auto.components.settings.repository.search.syncFork',
              'sync fork'
            ),
            ...translateSearchKeyword(
              'auto.components.settings.repository.search.fastForward',
              'fast-forward'
            ),
            ...translateSearchKeyword(
              'auto.components.settings.repository.search.behindUpstream',
              'behind upstream'
            ),
            ...translateSearchKeyword(
              'auto.components.settings.repository.search.origin',
              'origin'
            ),
            ...translateSearchKeyword(
              'auto.components.settings.repository.search.defaultBranch',
              'default branch'
            )
          ]
        }
      : undefined
  const projectRuntime = !isLocalWindowsProject
    ? undefined
    : {
        title: t('auto.components.settings.repository.search.7a89e2dc09', 'Project runtime'),
        description: t(
          'auto.components.settings.repository.search.projectRuntimeDescription',
          'Choose whether this project runs on Windows or WSL.'
        ),
        keywords: [
          repo.displayName,
          ...translateSearchKeyword(
            'auto.components.settings.repository.search.runtime',
            'runtime'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.repository.search.execution',
            'execution'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.repository.search.windowsHost',
            'windows host'
          ),
          ...translateSearchKeyword('auto.components.settings.repository.search.wsl', 'wsl'),
          ...translateSearchKeyword('auto.components.settings.repository.search.distro', 'distro'),
          ...translateSearchKeyword(
            'auto.components.settings.repository.search.agentRuntime',
            'agent runtime'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.repository.search.skillRuntime',
            'skill runtime'
          )
        ]
      }
  const { removeProject, sidebarVisibility } = getRepositoryPresenceSearchEntries(repo, t)
  return {
    agentTrust: getRepositoryAgentTrustSearchEntry(),
    browserProfile: getRepositoryBrowserProfileSearchEntry(t),
    jira,
    notion,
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
  add('general', parts.jira, parts.notion, parts.displayName, parts.icon)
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
    parts.jira,
    parts.notion,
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
