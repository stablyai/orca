import { useCallback, useEffect, useMemo } from 'react'
import type { GitHubWorkItem } from '../../../../src/shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../src/shared/gitlab/gitlab-types'
import type { LinearIssue } from '../../../../src/shared/linear/issue-types'
import { resolveComposerManualBranchNameChange } from '../../../../src/shared/new-workspace/composer-branch-selection'
import { resolveGitHubWorkItemIdentity } from '../../../../src/shared/new-workspace/github-work-item-identity'
import { getForkPushWarning } from '../../../../src/shared/new-workspace/fork-push-warning'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { JiraIssue } from '../../../../src/shared/jira/jira-types'
import {
  buildGitHubLinkedWorkItem,
  buildGitLabLinkedWorkItem,
  buildJiraLinkedWorkItem,
  buildLinearLinkedWorkItem,
  buildSmartNameSelection,
  resolveComposerBranchPick,
  resolveComposerCreateSelection,
  resolveJiraAutoName,
  resolveLinearAutoName,
  resolveWorkItemAutoName
} from './composer-linked-work-item'
import {
  resolveComposerHostedItemBase,
  toComposerBaseState,
  type ComposerHostedBase
} from './composer-source-base-resolve'
import type {
  MobileComposerCreateSelection,
  SmartNameSelection
} from './mobile-composer-source-types'
import {
  getWorkspaceSourceName,
  type WorkspaceSourceLinkedItem as MobileLinkedWorkItem
} from '../../../../src/shared/new-workspace/workspace-source'
import type { JiraIssueKeyCasing } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import { getBaseResolveError } from './composer-source-copy'
import { useComposerSourceState, type ComposerSourceState } from './use-composer-source-state'

type UseMobileComposerSourceArgs = {
  initial?: ComposerSourceState | null
  client: RpcClient | null
  selectedRepoId: string | null
  worktreeBranches?: readonly string[]
  jiraIssueKeyCasing: JiraIssueKeyCasing | undefined
  onError?: (message: string) => void
}

export function useMobileComposerSource(args: UseMobileComposerSourceArgs) {
  const {
    initial,
    client,
    selectedRepoId,
    worktreeBranches = [],
    jiraIssueKeyCasing,
    onError
  } = args
  const {
    linkedWorkItem,
    setLinkedWorkItem,
    base,
    setBase,
    reuseEligibleBranch,
    setReuseEligibleBranch,
    reuseSelectedBranch,
    setReuseSelectedBranch,
    forkPushWarning,
    setForkPushWarning,
    resolvingBase,
    setResolvingBase,
    branchCreateIntent,
    setBranchCreateIntent,
    branchSelectionRef,
    resolveTokenRef,
    name,
    setName,
    setNameState,
    lastAutoNameRef,
    applyAutoName,
    isNameAutoManaged,
    clearBaseAndBranch,
    movable,
    isEmpty,
    snapshot,
    restore
  } = useComposerSourceState(initial)

  const runBaseResolve = useCallback(
    (token: number, resolve: Promise<ComposerHostedBase>) => {
      setResolvingBase(true)
      void resolve
        .then((result) => {
          if (resolveTokenRef.current !== token) {
            return
          }
          setBase(toComposerBaseState(result))
          setForkPushWarning(getForkPushWarning(result))
        })
        .catch((error: unknown) => {
          if (resolveTokenRef.current === token) {
            setBase({})
            onError?.(getBaseResolveError(error))
          }
        })
        .finally(() => {
          if (resolveTokenRef.current === token) {
            setResolvingBase(false)
          }
        })
    },
    [onError]
  )

  // Cross-repo selection can precede selectedRepoId committing.
  const selectHostedItem = useCallback(
    (args: {
      item: {
        repoId?: string
        type: 'issue' | 'pr' | 'mr'
        number: number
        branchName?: string
        baseRefName?: string
        isCrossRepository?: boolean
      }
      provider: 'github' | 'gitlab'
      linked: MobileLinkedWorkItem
      autoName: string
    }) => {
      const token = (resolveTokenRef.current += 1)
      const repoId = args.item.repoId || selectedRepoId
      setLinkedWorkItem(args.linked)
      applyAutoName(args.autoName, name)
      clearBaseAndBranch()
      if (!client || !repoId) {
        return
      }
      const pending = resolveComposerHostedItemBase({
        ...args.item,
        client,
        repoId,
        provider: args.provider
      })
      if (pending) {
        runBaseResolve(token, pending)
      }
    },
    [applyAutoName, clearBaseAndBranch, client, name, runBaseResolve, selectedRepoId]
  )

  const handleSmartGitHubItemSelect = useCallback(
    (item: GitHubWorkItem) => {
      const identity = resolveGitHubWorkItemIdentity(item)
      selectHostedItem({
        item: { ...item, ...identity },
        provider: 'github',
        linked: buildGitHubLinkedWorkItem({
          ...identity,
          title: item.title,
          url: item.url,
          repoId: item.repoId
        }),
        autoName: resolveWorkItemAutoName({ ...identity, title: item.title, provider: 'github' })
      })
    },
    [selectHostedItem]
  )

  const handleSmartGitLabItemSelect = useCallback(
    (item: GitLabWorkItem) => {
      selectHostedItem({
        item,
        provider: 'gitlab',
        linked: buildGitLabLinkedWorkItem({
          projectRef: item.projectRef,
          type: item.type,
          number: item.number,
          title: item.title,
          url: item.url,
          repoId: item.repoId
        }),
        autoName: resolveWorkItemAutoName({
          type: item.type,
          number: item.number,
          title: item.title,
          provider: 'gitlab'
        })
      })
    },
    [selectHostedItem]
  )

  const selectIdentifiedIssue = useCallback(
    (args: { linked: MobileLinkedWorkItem; suggested: string; identifier: string }) => {
      resolveTokenRef.current += 1
      setLinkedWorkItem(args.linked)
      // Lookup-query text may adopt the resolved issue’s name.
      const identifierTyped =
        !linkedWorkItem && name.trim().toLowerCase() === args.identifier.toLowerCase()
      if (identifierTyped && args.suggested) {
        setNameState(args.suggested)
        lastAutoNameRef.current = args.suggested
      } else {
        applyAutoName(args.suggested, name)
      }
      // As desktop: Linear's suggested branch, kept through name edits.
      clearBaseAndBranch({ branchNameOverride: args.linked.linearBranchName })
    },
    [applyAutoName, clearBaseAndBranch, lastAutoNameRef, linkedWorkItem, name, setNameState]
  )

  const handleSmartLinearIssueSelect = useCallback(
    (issue: LinearIssue) =>
      selectIdentifiedIssue({
        linked: buildLinearLinkedWorkItem(issue),
        suggested: resolveLinearAutoName(issue),
        identifier: issue.identifier
      }),
    [selectIdentifiedIssue]
  )

  const handleSmartJiraIssueSelect = useCallback(
    (issue: JiraIssue) =>
      selectIdentifiedIssue({
        linked: buildJiraLinkedWorkItem(issue),
        suggested: resolveJiraAutoName(issue, jiraIssueKeyCasing),
        identifier: issue.key
      }),
    [jiraIssueKeyCasing, selectIdentifiedIssue]
  )

  // The setting can load, or change with the project's server, after the pick. A cleared name stays clear.
  useEffect(() => {
    if (jiraIssueKeyCasing && linkedWorkItem?.jiraIdentifier && name.trim()) {
      applyAutoName(getWorkspaceSourceName(linkedWorkItem, { jiraIssueKeyCasing }).seedName, name)
    }
  }, [jiraIssueKeyCasing])

  const handleSmartBranchSelect = useCallback(
    (refName: string, localBranchName: string) => {
      resolveTokenRef.current += 1
      setLinkedWorkItem(null)
      setForkPushWarning(null)
      setBranchCreateIntent(false)
      setResolvingBase(false)
      const pick = resolveComposerBranchPick({
        refName,
        localBranchName,
        currentName: name,
        lastAutoName: lastAutoNameRef.current,
        worktreeBranches
      })
      setReuseEligibleBranch(pick.reuseEligibleBranch)
      setReuseSelectedBranch(pick.reuseSelectedBranch)
      setBase(pick.base)
      branchSelectionRef.current = { refName, localBranchName }
      if (pick.name !== undefined) {
        setNameState(pick.name)
        lastAutoNameRef.current = pick.lastAutoName ?? ''
      }
    },
    [name, worktreeBranches]
  )

  const handleSmartCreateBranch = useCallback(
    (branchName: string) => {
      resolveTokenRef.current += 1
      setLinkedWorkItem(null)
      clearBaseAndBranch()
      setNameState(branchName)
      lastAutoNameRef.current = branchName
      setBranchCreateIntent(true)
    },
    [clearBaseAndBranch]
  )

  const handleClearSmartNameSelection = useCallback(() => {
    resolveTokenRef.current += 1
    setLinkedWorkItem(null)
    clearBaseAndBranch()
    setResolvingBase(false)
    if (name === lastAutoNameRef.current) {
      setNameState('')
      lastAutoNameRef.current = ''
    }
  }, [clearBaseAndBranch, name])

  const handleBranchNameOverrideChange = useCallback(
    (value: string) => {
      setReuseSelectedBranch(false)
      const { forkPushWarning: nextWarning, ...nextBase } = resolveComposerManualBranchNameChange({
        value,
        pushTarget: base.pushTarget,
        forkPushWarning
      })
      setBase({ ...base, ...nextBase })
      setForkPushWarning(nextWarning)
    },
    [base, forkPushWarning]
  )

  const smartNameSelection = useMemo<SmartNameSelection | null>(
    () => buildSmartNameSelection({ linkedWorkItem, baseBranch: base.baseBranch }),
    [base.baseBranch, linkedWorkItem]
  )

  const createSelection = useMemo<MobileComposerCreateSelection | null>(
    () =>
      resolveComposerCreateSelection({
        linkedWorkItem,
        base,
        branch: branchSelectionRef.current,
        reuseEligibleBranch,
        reuseSelectedBranch,
        branchCreateIntent,
        name
      }),
    [base, branchCreateIntent, linkedWorkItem, name, reuseEligibleBranch, reuseSelectedBranch]
  )

  return {
    name,
    setName,
    movable,
    isEmpty,
    snapshot,
    restore,
    linkedWorkItem,
    branchNameOverride: base.branchNameOverride,
    handleBranchNameOverrideChange,
    reuseEligibleBranch,
    reuseSelectedBranch,
    setReuseSelectedBranch: (next: boolean) => {
      setReuseSelectedBranch(next)
      setBase((current) => ({
        ...current,
        branchNameOverride: next ? (reuseEligibleBranch ?? undefined) : undefined
      }))
    },
    forkPushWarning,
    resolvingBase,
    isNameAutoManaged,
    smartNameSelection,
    createSelection,
    handleSmartGitHubItemSelect,
    handleSmartGitLabItemSelect,
    handleSmartLinearIssueSelect,
    handleSmartJiraIssueSelect,
    handleSmartBranchSelect,
    handleSmartCreateBranch,
    handleClearSmartNameSelection
  }
}

export type MobileComposerSource = ReturnType<typeof useMobileComposerSource>
