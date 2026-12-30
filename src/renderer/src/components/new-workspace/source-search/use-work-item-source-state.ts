import { useGitHubTaskItems } from '@/lib/work-items/github/useGitHubTaskItems'
import { useRef, useState } from 'react'
import type { RepoSlug } from '../../../../../shared/github/repositories/links'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import type { JiraIssue } from '../../../../../shared/jira/jira-types'
import type { MatterIssue } from '#shared/matter/matter-types'
import type { BaseRefSearchResult } from '../../../../../shared/repository/repo-types'
import type { SmartNameMode } from '../../../../../shared/new-workspace/smart-workspace-source-results'
import type { MrStateFilter } from './smart-workspace-localized-options'
import type { CrossRepoPrompt } from '@/lib/workspace/creation/smart-workspace-name-field-model'

export function useWorkItemSourceState(textOnly: boolean, value: string) {
  const [mode, setMode] = useState<SmartNameMode>(textOnly ? 'text' : 'smart')
  const [mrStateFilter, setMrStateFilter] = useState<MrStateFilter>('opened')
  const [debouncedQuery, setDebouncedQuery] = useState(value)
  const [rawGithubItems, setGithubItems] = useState<GitHubWorkItem[]>([])
  const githubItems = useGitHubTaskItems(rawGithubItems)
  const [gitlabItems, setGitlabItems] = useState<GitLabWorkItem[]>([])
  const [branches, setBranches] = useState<BaseRefSearchResult[]>([])
  const [branchResultsSource, setBranchResultsSource] = useState<{
    repoId: string
    query: string
  } | null>(null)
  const [jiraIssues, setJiraIssues] = useState<JiraIssue[]>([])
  const [matterIssues, setMatterIssues] = useState<MatterIssue[]>([])
  const [githubLoading, setGithubLoading] = useState(false)
  const [gitlabLoading, setGitlabLoading] = useState(false)
  const [branchesLoading, setBranchesLoading] = useState(false)
  const [linearUrlLoadingFeedbackQuery, setLinearUrlLoadingFeedbackQuery] = useState<string | null>(
    null
  )
  const [jiraLoading, setJiraLoading] = useState(false)
  const [matterLoading, setMatterLoading] = useState(false)
  const [commandValue, setCommandValue] = useState('')
  const repoSlugCacheRef = useRef<Map<string, RepoSlug>>(new Map())
  const handledCrossRepoUrlRef = useRef<string | null>(null)
  const [crossRepoPrompt, setCrossRepoPrompt] = useState<CrossRepoPrompt | null>(null)

  return {
    mode,
    setMode,
    mrStateFilter,
    setMrStateFilter,
    debouncedQuery,
    setDebouncedQuery,
    githubItems,
    setGithubItems,
    gitlabItems,
    setGitlabItems,
    branches,
    setBranches,
    branchResultsSource,
    setBranchResultsSource,
    jiraIssues,
    setJiraIssues,
    matterIssues,
    setMatterIssues,
    githubLoading,
    setGithubLoading,
    gitlabLoading,
    setGitlabLoading,
    branchesLoading,
    setBranchesLoading,
    linearUrlLoadingFeedbackQuery,
    setLinearUrlLoadingFeedbackQuery,
    jiraLoading,
    setJiraLoading,
    matterLoading,
    setMatterLoading,
    commandValue,
    setCommandValue,
    repoSlugCacheRef,
    handledCrossRepoUrlRef,
    crossRepoPrompt,
    setCrossRepoPrompt
  }
}
