// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { i18n } from '@/i18n/i18n'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import { createWorktreePaletteRequestGuard } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import {
  parseCmdJTaskSourceUrl,
  type CmdJTaskSourceUrl
} from '@/lib/workspace/search/worktrees/worktree-palette-task-url-match'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { Project, ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { useWorktreeJumpPaletteTaskUrl } from './use-worktree-jump-palette-task-url'

const ZH_INITIAL_BUNDLE = {
  worktreeJumpPalette: {
    taskUrl: {
      githubPr: 'ZH GitHub PR',
      createGithub: 'ZH 创建 {{kindLabel}} {{repo}}#{{number}}',
      gitlabMr: 'ZH GitLab MR',
      createGitlab: 'ZH 创建 {{kindLabel}} {{project}}{{identifier}}',
      createJira: 'ZH 创建 Jira {{issueKey}}'
    }
  },
  auto: {
    components: {
      sidebar: {
        SidebarWorkspaceOptionsMenu: {
          jiraIssue: 'ZH Jira 议题'
        }
      }
    }
  }
}

function requireTaskSourceUrl(url: string): CmdJTaskSourceUrl {
  const parsed = parseCmdJTaskSourceUrl(url)
  if (!parsed) {
    throw new Error(`Expected valid task URL: ${url}`)
  }
  return parsed
}

function wrapper({ children }: { children: ReactNode }): React.JSX.Element {
  return <TranslationScopeProvider>{children}</TranslationScopeProvider>
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  i18n.addResourceBundle('zh', 'translation', ZH_INITIAL_BUNDLE, false, true)
})

afterEach(async () => {
  cleanup()
  await act(async () => {
    await i18n.changeLanguage('en')
  })
  i18n.removeResourceBundle('zh', 'translation')
  vi.unstubAllGlobals()
})

describe('useWorktreeJumpPaletteTaskUrl', () => {
  it.each([
    {
      label: 'GitHub pull request',
      url: 'https://github.com/stablyai/orca/pull/4541',
      beforeKind: 'GitHub pull request',
      beforeCreate: 'Create worktree from GitHub pull request stablyai/orca#4541',
      afterKind: 'ZH GitHub PR',
      afterCreate: 'ZH 创建 ZH GitHub PR stablyai/orca#4541'
    },
    {
      label: 'GitLab merge request',
      url: 'https://gitlab.com/acme/app/-/merge_requests/12',
      beforeKind: 'GitLab merge request',
      beforeCreate: 'Create worktree from GitLab merge request gitlab.com/acme/app!12',
      afterKind: 'ZH GitLab MR',
      afterCreate: 'ZH 创建 ZH GitLab MR gitlab.com/acme/app!12'
    },
    {
      label: 'Jira issue',
      url: 'https://acme.atlassian.net/browse/ORCA-4541',
      beforeKind: 'Jira issue',
      beforeCreate: 'Create worktree from Jira issue ORCA-4541',
      afterKind: 'ZH Jira 议题',
      afterCreate: 'ZH 创建 Jira ORCA-4541'
    }
  ])(
    'refreshes $label preview labels when the UI language changes without remounting',
    async ({ url, beforeKind, beforeCreate, afterKind, afterCreate }) => {
      const taskSourceUrl = requireTaskSourceUrl(url)
      const createLookupGuard = createWorktreePaletteRequestGuard()

      const openSession = {}
      const { result } = renderHook(
        () =>
          useWorktreeJumpPaletteTaskUrl({
            openSession,
            createWorktreeName: url,
            taskSourceUrl,
            createLookupGuard
          }),
        { wrapper }
      )
      await act(async () => {})

      expect(result.current.taskUrlCreatePreview?.kindLabel).toBe(beforeKind)
      expect(result.current.taskUrlCreatePreview?.createLabel).toBe(beforeCreate)

      await act(async () => {
        await i18n.changeLanguage('zh')
      })

      expect(result.current.taskUrlCreatePreview?.kindLabel).toBe(afterKind)
      expect(result.current.taskUrlCreatePreview?.createLabel).toBe(afterCreate)
    }
  )

  it('refreshes preview labels when a language pack updates the active language bundle and preserves memo identity otherwise', async () => {
    const url = 'https://github.com/stablyai/orca/pull/4541'
    const taskSourceUrl = requireTaskSourceUrl(url)
    const createLookupGuard = createWorktreePaletteRequestGuard()

    await act(async () => {
      await i18n.changeLanguage('zh')
    })

    const { result, rerender } = renderHook(
      () =>
        useWorktreeJumpPaletteTaskUrl({
          openSession: null,
          createWorktreeName: url,
          taskSourceUrl,
          createLookupGuard
        }),
      { wrapper }
    )

    const initialPreview = result.current.taskUrlCreatePreview
    expect(initialPreview?.kindLabel).toBe('ZH GitHub PR')
    expect(initialPreview?.createLabel).toBe('ZH 创建 ZH GitHub PR stablyai/orca#4541')

    rerender()
    expect(result.current.taskUrlCreatePreview).toBe(initialPreview)

    act(() => {
      i18n.addResourceBundle(
        'zh',
        'translation',
        {
          worktreeJumpPalette: {
            taskUrl: {
              githubPr: 'PACK GitHub PR',
              createGithub: 'PACK 创建 {{kindLabel}} {{repo}}#{{number}}'
            }
          }
        },
        true,
        true
      )
    })

    expect(result.current.taskUrlCreatePreview?.kindLabel).toBe('PACK GitHub PR')
    expect(result.current.taskUrlCreatePreview?.createLabel).toBe(
      'PACK 创建 PACK GitHub PR stablyai/orca#4541'
    )
  })
})

// A pasted GitHub link in Cmd+J is a user act, so its read may start a stopped WSL distro (E9).
describe('useWorktreeJumpPaletteTaskUrl on a stopped WSL distro', () => {
  const URL = 'https://github.com/stablyai/orca/issues/4541'
  const ITEM = {
    id: 'I_4541',
    type: 'issue' as const,
    number: 4541,
    title: 'Wake a stopped distro for a pasted link',
    state: 'open' as const,
    url: URL,
    labels: [],
    updatedAt: '2026-12-21T00:00:00Z',
    author: 'octocat'
  }

  const repo: Repo = {
    id: 'repo-wsl',
    path: '\\\\wsl.localhost\\Ubuntu\\src\\orca',
    displayName: 'orca',
    badgeColor: '#666666',
    addedAt: 1,
    executionHostId: LOCAL_EXECUTION_HOST_ID
  }
  const project: Project = {
    id: 'orca',
    displayName: 'orca',
    badgeColor: '#111111',
    sourceRepoIds: ['repo-wsl'],
    createdAt: 1,
    updatedAt: 1
  }
  const setup: ProjectHostSetup = {
    id: 'setup-wsl',
    projectId: 'orca',
    hostId: LOCAL_EXECUTION_HOST_ID,
    repoId: 'repo-wsl',
    path: repo.path,
    displayName: 'orca',
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 1,
    updatedAt: 1
  }
  const state = {
    repos: [repo],
    projects: [project],
    projectHostSetups: [setup],
    activeRepoId: 'repo-wsl',
    activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    workspaceHostScope: 'all',
    settings: { ...getDefaultSettings('/home/test') }
  } satisfies Partial<AppState>

  const initialState = useAppStore.getState()

  beforeEach(() => {
    useAppStore.setState(state)
    vi.stubGlobal('api', {
      gh: {
        workItemByOwnerRepo: async (args: { wakeWslDistro?: boolean }) => {
          if (args.wakeWslDistro !== true) {
            throw new Error("WSL distro 'Ubuntu' is not running.")
          }
          return ITEM
        }
      }
    })
  })

  afterEach(() => {
    useAppStore.setState(initialState, true)
  })

  it('wakes the distro and resolves the linked issue preview', async () => {
    const taskSourceUrl = parseCmdJTaskSourceUrl(URL)
    const openSession = {}
    const { result } = renderHook(() =>
      useWorktreeJumpPaletteTaskUrl({
        openSession,
        createWorktreeName: URL,
        taskSourceUrl,
        createLookupGuard: createWorktreePaletteRequestGuard()
      })
    )
    await waitFor(() => expect(result.current.currentGitHubWorkItemPreview?.loading).toBe(false))
    expect(result.current.currentGitHubWorkItemPreview?.item?.title).toBe(
      'Wake a stopped distro for a pasted link'
    )
  })
})
