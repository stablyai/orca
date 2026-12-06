import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { GitCommitHorizontal, GitPullRequest } from 'lucide-react'
import { toast } from 'sonner'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { TaskFolderPrStatusBadge } from './TaskFolderPrStatusBadge'
import { TaskFolderRepoCard } from './TaskFolderRepoCard'
import { TaskFolderRepoFilterBar } from './TaskFolderRepoFilterBar'

type TaskFolderUnifiedSourceControlProps = {
  worktreeId: string
  taskFolderRoot: string
  members: readonly TaskFolderMemberCheckout[]
  anchorCheckoutPath: string
  anchorContent: React.ReactNode
}

export function TaskFolderUnifiedSourceControl({
  worktreeId,
  taskFolderRoot,
  members,
  anchorCheckoutPath,
  anchorContent
}: TaskFolderUnifiedSourceControlProps): React.JSX.Element {
  const t = useTranslate()
  const [snapshot, setSnapshot] = useState<MultiRepoWorkspaceStatusSnapshot | null>(null)
  const [selectedRepoRoot, setSelectedRepoRoot] = useState<string>('all')
  const [excludedRoots, setExcludedRoots] = useState<Record<string, boolean>>({})
  const [batchMessage, setBatchMessage] = useState('')
  const [commitMessages, setCommitMessages] = useState<Record<string, string>>({})
  const [batchRunning, setBatchRunning] = useState(false)
  const [committingRoot, setCommittingRoot] = useState<string | null>(null)
  const [pushingRoot, setPushingRoot] = useState<string | null>(null)
  const loadSeqRef = useRef(0)

  const loadStatus = useCallback(async (): Promise<void> => {
    const seq = ++loadSeqRef.current
    try {
      const next = await window.api.projects.getMultiRepoStatus({
        worktreeId,
        workspaceRoot: taskFolderRoot,
        explicitMembers: [...members],
        discoverNested: false
      })
      if (loadSeqRef.current === seq) {
        setSnapshot(next)
      }
    } catch {
      if (loadSeqRef.current === seq) {
        setSnapshot(null)
      }
    }
  }, [worktreeId, taskFolderRoot, members])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  const repositories = useMemo(() => snapshot?.repositories ?? [], [snapshot])
  const totalChanges = useMemo(
    () => repositories.reduce((sum, repo) => sum + repo.changes.length, 0),
    [repositories]
  )
  const includedRepos = useMemo(
    () => repositories.filter((repo) => !excludedRoots[repo.rootPath]),
    [repositories, excludedRoots]
  )
  const includedDirtyRepos = useMemo(
    () => includedRepos.filter((repo) => repo.changes.length > 0),
    [includedRepos]
  )
  const includedStagedRepos = useMemo(
    () => includedDirtyRepos.filter((repo) => repo.changes.some((change) => change.staged)),
    [includedDirtyRepos]
  )
  const excludedCount = repositories.length - includedRepos.length

  const toggleExclude = (rootPath: string): void => {
    setExcludedRoots((prev) => ({ ...prev, [rootPath]: !prev[rootPath] }))
  }

  const handleSingleCommit = async (
    rootPath: string,
    displayName: string,
    stagedOnly: boolean
  ): Promise<void> => {
    const message = (commitMessages[rootPath] ?? '').trim()
    if (!message || committingRoot || batchRunning) {
      return
    }
    setCommittingRoot(rootPath)
    try {
      const res = await window.api.projects.commitCompanionMember({
        worktreeId,
        memberRootPath: rootPath,
        message,
        stageAllIfIndexEmpty: !stagedOnly
      })
      setCommitMessages((prev) => ({ ...prev, [rootPath]: '' }))
      toast.success(
        t('sourceControl.multiRepo.committed', 'Committed {{name}} ({{hash}})', {
          name: displayName,
          hash: res.commitHash
        })
      )
      await loadStatus()
      setCommittingRoot(null)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      setCommittingRoot(null)
    }
  }

  const handleSinglePushAndPr = async (rootPath: string, displayName: string): Promise<void> => {
    if (pushingRoot || batchRunning) {
      return
    }
    setPushingRoot(rootPath)
    try {
      const res = await window.api.projects.pushCompanionMember({
        worktreeId,
        memberRootPath: rootPath
      })
      toast.success(
        t('sourceControl.multiRepo.pushed', 'Pushed {{name}} to {{remote}} ({{branch}})', {
          name: displayName,
          remote: res.remote,
          branch: res.branch
        })
      )
      if (res.compareUrl) {
        await openSystemHttpLink(res.compareUrl)
      }
      await loadStatus()
      setPushingRoot(null)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      setPushingRoot(null)
    }
  }

  const handleBatchCommit = async (): Promise<void> => {
    const message = batchMessage.trim()
    const stagedOnly = includedStagedRepos.length > 0
    const targetRepos = stagedOnly ? includedStagedRepos : includedDirtyRepos
    if (!message || targetRepos.length === 0 || batchRunning) {
      return
    }
    setBatchRunning(true)
    const committedNames: string[] = []
    const failures: string[] = []
    for (const repo of targetRepos) {
      try {
        const res = await window.api.projects.commitCompanionMember({
          worktreeId,
          memberRootPath: repo.rootPath,
          message,
          stageAllIfIndexEmpty: !stagedOnly
        })
        committedNames.push(`${repo.displayName} (${res.commitHash})`)
      } catch (error) {
        failures.push(
          `${repo.displayName}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
    if (committedNames.length > 0) {
      setBatchMessage('')
      toast.success(
        t('sourceControl.multiRepo.batchCommitted', 'Committed {{summary}}', {
          summary: committedNames.join(', ')
        })
      )
    }
    if (failures.length > 0) {
      toast.error(failures.join('\n'))
    }
    await loadStatus()
    setBatchRunning(false)
  }

  const handleBatchPushAndPr = async (): Promise<void> => {
    if (includedRepos.length === 0 || batchRunning) {
      return
    }
    setBatchRunning(true)
    const pushedNames: string[] = []
    const failures: string[] = []
    for (const repo of includedRepos) {
      try {
        const res = await window.api.projects.pushCompanionMember({
          worktreeId,
          memberRootPath: repo.rootPath
        })
        pushedNames.push(repo.displayName)
        if (res.compareUrl) {
          await openSystemHttpLink(res.compareUrl)
        }
      } catch (error) {
        failures.push(
          `${repo.displayName}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
    if (pushedNames.length > 0) {
      toast.success(
        t('sourceControl.multiRepo.batchPushed', 'Pushed {{repos}}', {
          repos: pushedNames.join(', ')
        })
      )
    }
    if (failures.length > 0) {
      toast.error(failures.join('\n'))
    }
    await loadStatus()
    setBatchRunning(false)
  }

  const focusedRepo =
    selectedRepoRoot === 'all'
      ? null
      : (repositories.find((repo) => repo.rootPath === selectedRepoRoot) ?? null)

  const hasStagedInBatch = includedStagedRepos.length > 0
  const batchCommitLabel = hasStagedInBatch
    ? t('sourceControl.multiRepo.batchCommitStaged', 'Commit staged ({{count}})', {
        count: includedStagedRepos.length
      })
    : t('sourceControl.multiRepo.batchStageAllAndCommit', 'Stage all & commit ({{count}})', {
        count: includedDirtyRepos.length
      })
  const focusedHasStaged = Boolean(focusedRepo?.changes.some((change) => change.staged))
  const focusedCommitLabel = focusedHasStaged
    ? t('sourceControl.multiRepo.commitStaged', 'Commit staged')
    : t('sourceControl.multiRepo.stageAllAndCommit', 'Stage all & commit')

  return (
    <div className="flex flex-1 flex-col">
      <TaskFolderRepoFilterBar
        repositories={repositories}
        totalChanges={totalChanges}
        selectedRepoRoot={selectedRepoRoot}
        onSelectRepoRoot={setSelectedRepoRoot}
        onRefresh={() => void loadStatus()}
        rightSlot={
          <TaskFolderPrStatusBadge
            repositories={repositories}
            members={members}
            onPushAndPr={(rootPath, displayName) =>
              void handleSinglePushAndPr(rootPath, displayName)
            }
          />
        }
      />

      {selectedRepoRoot === anchorCheckoutPath ? (
        anchorContent
      ) : (
        <div className="flex flex-1 flex-col">
          <div className="space-y-2 border-b border-border/60 px-3 py-2.5">
            <Input
              value={focusedRepo ? (commitMessages[focusedRepo.rootPath] ?? '') : batchMessage}
              onChange={(event) => {
                const next = event.target.value
                if (focusedRepo) {
                  setCommitMessages((prev) => ({ ...prev, [focusedRepo.rootPath]: next }))
                } else {
                  setBatchMessage(next)
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  if (focusedRepo) {
                    void handleSingleCommit(
                      focusedRepo.rootPath,
                      focusedRepo.displayName,
                      focusedHasStaged
                    )
                  } else {
                    void handleBatchCommit()
                  }
                }
              }}
              placeholder={
                focusedRepo
                  ? t('sourceControl.multiRepo.commitPlaceholder', 'Commit message...')
                  : t(
                      'sourceControl.multiRepo.batchCommitPlaceholder',
                      'Commit message for {{count}} selected repo(s)...',
                      { count: includedDirtyRepos.length }
                    )
              }
              disabled={
                focusedRepo
                  ? committingRoot === focusedRepo.rootPath || focusedRepo.changes.length === 0
                  : batchRunning || includedDirtyRepos.length === 0
              }
            />
            <div className="grid grid-cols-2 gap-1.5">
              <Button
                type="button"
                variant="secondary"
                size="xs"
                disabled={
                  focusedRepo
                    ? committingRoot === focusedRepo.rootPath ||
                      !(commitMessages[focusedRepo.rootPath] ?? '').trim() ||
                      focusedRepo.changes.length === 0
                    : batchRunning || !batchMessage.trim() || includedDirtyRepos.length === 0
                }
                onClick={() =>
                  focusedRepo
                    ? void handleSingleCommit(
                        focusedRepo.rootPath,
                        focusedRepo.displayName,
                        focusedHasStaged
                      )
                    : void handleBatchCommit()
                }
              >
                <GitCommitHorizontal className="size-3" />
                {focusedRepo ? focusedCommitLabel : batchCommitLabel}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={
                  focusedRepo
                    ? pushingRoot === focusedRepo.rootPath
                    : batchRunning || includedRepos.length === 0
                }
                onClick={() =>
                  focusedRepo
                    ? void handleSinglePushAndPr(focusedRepo.rootPath, focusedRepo.displayName)
                    : void handleBatchPushAndPr()
                }
              >
                <GitPullRequest className="size-3" />
                {focusedRepo
                  ? t('sourceControl.multiRepo.pushPr', 'Push & PR')
                  : t('sourceControl.multiRepo.batchPushPr', 'Push & PR ({{count}})', {
                      count: includedRepos.length
                    })}
              </Button>
            </div>
            {!focusedRepo ? (
              <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                <span>
                  {t(
                    'sourceControl.multiRepo.includedSummary',
                    '{{included}} of {{total}} repos included',
                    { included: includedRepos.length, total: repositories.length }
                  )}
                </span>
                {excludedCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => setExcludedRoots({})}
                    className="font-medium text-foreground hover:underline"
                  >
                    {t('sourceControl.multiRepo.includeAll', 'Include all')}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          {focusedRepo ? (
            <TaskFolderRepoCard
              key={`${worktreeId}:${focusedRepo.rootPath}`}
              worktreeId={worktreeId}
              repo={focusedRepo}
              showIncludeToggle={false}
              included
              onToggleInclude={() => {}}
              defaultExpanded
              isPushing={pushingRoot === focusedRepo.rootPath}
              onPushAndPr={() =>
                void handleSinglePushAndPr(focusedRepo.rootPath, focusedRepo.displayName)
              }
            />
          ) : (
            <div className="divide-y divide-border/50">
              {repositories.map((repo) => (
                <TaskFolderRepoCard
                  key={repo.rootPath}
                  worktreeId={worktreeId}
                  repo={repo}
                  showIncludeToggle
                  included={!excludedRoots[repo.rootPath]}
                  onToggleInclude={() => toggleExclude(repo.rootPath)}
                  defaultExpanded={repo.changes.length > 0}
                  isPushing={pushingRoot === repo.rootPath}
                  onPushAndPr={() => void handleSinglePushAndPr(repo.rootPath, repo.displayName)}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
