import { useCallback, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { MobileWorkspaceRepo } from '../new-workspace/creation/forms/new-worktree-modal-types'
import type { CloneJob } from './add-project-flow-types'
import type { CloneTarget } from './project-admission-operations'
import { projectCloneRuns } from './project-clone-runs'
import type { ProjectAdmissionHost } from './use-project-admission-hosts'

const IDLE: CloneJob = { status: 'idle' }

export function useProjectClone<Tag>(
  cloneScope: string | undefined,
  hosts: readonly ProjectAdmissionHost[],
  onLanded: (
    repo: MobileWorkspaceRepo,
    host: ProjectAdmissionHost,
    tag: Tag | undefined,
    startedIn: number
  ) => void
) {
  const localScope = useId()
  const scope = cloneScope ?? localScope
  const read = useCallback(() => projectCloneRuns.get(scope), [scope])
  const run = useSyncExternalStore(projectCloneRuns.subscribe, read, read)
  const [settledJob, setSettledJob] = useState<CloneJob>(IDLE)
  const failedCloneTag = useRef<Tag | undefined>(undefined)
  const job = run?.job ?? settledJob

  async function start(
    host: ProjectAdmissionHost,
    name: string,
    target: CloneTarget,
    tag: Tag | undefined,
    startedIn: number
  ): Promise<void> {
    setSettledJob(IDLE)
    const result = await projectCloneRuns.start(scope, host, name, target)
    if (result?.repo) {
      onLanded(result.repo, host, tag, startedIn)
    } else if (result?.job) {
      failedCloneTag.current = tag
      setSettledJob(result.job)
    }
  }

  return {
    job,
    host: run?.host ?? null,
    clearSettled: () => setSettledJob(IDLE),
    start,
    retry: async (startedIn: number) => {
      if (job.status === 'failed') {
        await start(job.retry.host, job.name, job.retry.target, failedCloneTag.current, startedIn)
      }
    },
    cancel: () => projectCloneRuns.cancel(scope, hosts),
    cancelling: run?.cancelling ?? false,
    cancelUnconfirmed: run?.cancelUnconfirmed ?? false
  }
}
