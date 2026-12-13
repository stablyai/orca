import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import { openSystemHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { TaskFolderPrStatusBadge } from './TaskFolderPrStatusBadge'
import { TaskFolderRepoCard } from './TaskFolderRepoCard'
import { TaskFolderRepoFilterBar } from './TaskFolderRepoFilterBar'
import { TaskFolderStatusError } from './TaskFolderStatusError'
import { useTaskFolderStatus } from './use-task-folder-status'
import {
  commitTaskFolderMember,
  pushTaskFolderMember,
  type TaskFolderSourceControlRoute
} from '@/runtime/source-control/git/runtime-task-folder-client'

type TaskFolderUnifiedSourceControlProps = {
  /** The Task Folder's host: this app's IPC, or the runtime of the host that owns it. */
  route: TaskFolderSourceControlRoute
  taskFolderRoot: string
  members: readonly TaskFolderMemberCheckout[]
  anchorCheckoutPath: string
  anchorContent: React.ReactNode
}

export function TaskFolderUnifiedSourceControl({
  route,
  taskFolderRoot,
  members,
  anchorCheckoutPath,
  anchorContent
}: TaskFolderUnifiedSourceControlProps): React.JSX.Element {
  const t = useTranslate()
  const [selectedRepoRoot, setSelectedRepoRoot] = useState<string>('all')
  const [excludedRoots, setExcludedRoots] = useState<Record<string, boolean>>({})
  const [batchMessage, setBatchMessage] = useState('')
  const [commitMessages, setCommitMessages] = useState<Record<string, string>>({})
  const [batchRunning, setBatchRunning] = useState(false)
  const [committingRoot, setCommittingRoot] = useState<string | null>(null)
  const [pushingRoot, setPushingRoot] = useState<string | null>(null)
  const { snapshot, failure, loadStatus } = useTaskFolderStatus(route, taskFolderRoot, members)
  const blocked = batchRunning || failure !== null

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
    if (!message || committingRoot || blocked) {
      return
    }
    setCommittingRoot(rootPath)
    try {
      const res = await commitTaskFolderMember(route, {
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
    if (pushingRoot || blocked) {
      return
    }
    setPushingRoot(rootPath)
    try {
      const res = await pushTaskFolderMember(route, rootPath)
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
    if (!message || targetRepos.length === 0 || blocked) {
      return
    }
    setBatchRunning(true)
    const committedNames: string[] = []
    const failures: string[] = []
    for (const repo of targetRepos) {
      try {
        const res = await commitTaskFolderMember(route, {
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
    if (includedRepos.length === 0 || blocked) {
      return
    }
    setBatchRunning(true)
    const pushedNames: string[] = []
    const failures: string[] = []
    for (const repo of includedRepos) {
      try {
        const res = await pushTaskFolderMember(route, repo.rootPath)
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
  const batchCommitCount = hasStagedInBatch ? includedStagedRepos.length : includedDirtyRepos.length
  const batchCommitTooltip = hasStagedInBatch
    ? t('sourceControl.multiRepo.batchCommitStaged', 'Commit staged ({{count}})', {
        count: includedStagedRepos.length
      })
    : t('sourceControl.multiRepo.batchStageAllAndCommit', 'Stage all & commit ({{count}})', {
        count: includedDirtyRepos.length
      })
  const focusedHasStaged = Boolean(focusedRepo?.changes.some((change) => change.staged))
  const focusedCommitTooltip = focusedHasStaged
    ? t('sourceControl.multiRepo.commitStaged', 'Commit staged')
    : t('sourceControl.multiRepo.stageAllAndCommit', 'Stage all & commit')
  const commitButtonLabel = focusedRepo
    ? t('sourceControl.multiRepo.commit', 'Commit')
    : t('sourceControl.multiRepo.batchCommit', 'Commit ({{count}})', { count: batchCommitCount })
  const commitTooltip = focusedRepo ? focusedCommitTooltip : batchCommitTooltip
  const pushButtonLabel = focusedRepo
    ? t('sourceControl.multiRepo.pushPr', 'Push & PR')
    : t('sourceControl.multiRepo.batchPushPr', 'Push & PR ({{count}})', {
        count: includedRepos.length
      })
  const commitDisabled = focusedRepo
    ? blocked ||
      committingRoot === focusedRepo.rootPath ||
      !(commitMessages[focusedRepo.rootPath] ?? '').trim() ||
      focusedRepo.changes.length === 0
    : blocked || !batchMessage.trim() || includedDirtyRepos.length === 0
  const pushDisabled = focusedRepo
    ? blocked || pushingRoot === focusedRepo.rootPath
    : blocked || includedRepos.length === 0

  // A repo-backed Task Folder keeps its single-repo view while the unified read has never worked.
  if (anchorContent && failure && snapshot === null) {
    return (
      <>
        <TaskFolderStatusError route={route} failure={failure} inline />
        {anchorContent}
      </>
    )
  }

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
            onPushAndPr={
              blocked
                ? undefined
                : (rootPath, displayName) => void handleSinglePushAndPr(rootPath, displayName)
            }
          />
        }
      />

      {failure ? <TaskFolderStatusError route={route} failure={failure} /> : null}

      {selectedRepoRoot === anchorCheckoutPath ? (
        anchorContent
      ) : (
        <div className="flex flex-1 flex-col">
          <div className="space-y-2 border-b border-border/60 px-3 py-2.5">
            <Input
              density="compact"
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
              placeholder={t('sourceControl.multiRepo.commitPlaceholder', 'Commit message')}
              disabled={
                focusedRepo
                  ? blocked ||
                    committingRoot === focusedRepo.rootPath ||
                    focusedRepo.changes.length === 0
                  : blocked || includedDirtyRepos.length === 0
              }
            />
            <div className="grid grid-cols-2 gap-1.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="flex min-w-0" tabIndex={commitDisabled ? 0 : undefined}>
                    <Button
                      type="button"
                      variant="secondary"
                      size="xs-tight"
                      className="min-w-0 w-full"
                      aria-description={commitTooltip}
                      disabled={commitDisabled}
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
                      <span className="truncate">{commitButtonLabel}</span>
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top">{commitTooltip}</TooltipContent>
              </Tooltip>
              <Button
                type="button"
                variant="outline"
                size="xs-tight"
                className="min-w-0 w-full"
                title={pushButtonLabel}
                disabled={pushDisabled}
                onClick={() =>
                  focusedRepo
                    ? void handleSinglePushAndPr(focusedRepo.rootPath, focusedRepo.displayName)
                    : void handleBatchPushAndPr()
                }
              >
                <span className="truncate">{pushButtonLabel}</span>
              </Button>
            </div>
            {!focusedRepo && excludedCount > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-2xs text-muted-foreground">
                <span>
                  {t(
                    'sourceControl.multiRepo.includedSummary',
                    '{{included}} of {{total}} repos included',
                    { included: includedRepos.length, total: repositories.length }
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => setExcludedRoots({})}
                  className="font-medium text-foreground hover:underline"
                >
                  {t('sourceControl.multiRepo.includeAll', 'Include all')}
                </button>
              </div>
            ) : null}
          </div>

          {focusedRepo ? (
            <TaskFolderRepoCard
              key={`${route.worktreeId}:${focusedRepo.rootPath}`}
              route={route}
              taskFolderRoot={taskFolderRoot}
              repo={focusedRepo}
              showIncludeToggle={false}
              included
              onToggleInclude={() => {}}
              defaultExpanded
              pushDisabled={blocked || pushingRoot === focusedRepo.rootPath}
              onPushAndPr={() =>
                void handleSinglePushAndPr(focusedRepo.rootPath, focusedRepo.displayName)
              }
            />
          ) : (
            <div className="divide-y divide-border/50">
              {repositories.map((repo) => (
                <TaskFolderRepoCard
                  key={repo.rootPath}
                  route={route}
                  taskFolderRoot={taskFolderRoot}
                  repo={repo}
                  showIncludeToggle
                  included={!excludedRoots[repo.rootPath]}
                  onToggleInclude={() => toggleExclude(repo.rootPath)}
                  defaultExpanded={repo.changes.length > 0}
                  pushDisabled={blocked || pushingRoot === repo.rootPath}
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
