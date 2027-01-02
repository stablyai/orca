import type { RunCoordinator } from '#shared/orchestration/run-coordinator'
import { resolveQualifiedFolderWorkspaceResult } from '#shared/folder-workspaces/folder-workspace-execution-host'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { RunRow } from '../../../../orchestration/db/orchestration-records'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  mailboxAddressOf,
  runCoordinatorKey,
  type OrchestrationCoordinatorKey
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import {
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { currentCoordinator } from './displaced-coordinator'

export function describeRunCoordinator(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  run: RunRow,
  records: AgentSessionRecordReader | null = readAgentSessionRecordStore()
): RunCoordinator | null {
  const stored = runCoordinatorKey(run)
  if (mailboxAddressOf(stored) === null) {
    return null
  }
  const { key, liveness } = currentCoordinator(runtime, db, stored)
  const workspaceId = coordinatorWorkspaceId(runtime, records, key)
  return { liveness, ...(workspaceId ? workspaceFields(runtime, workspaceId) : null) }
}

function coordinatorWorkspaceId(
  runtime: OrcaRuntimeService,
  records: AgentSessionRecordReader | null,
  { orcaSessionId, terminalHandle }: OrchestrationCoordinatorKey
): string | null | undefined {
  if (orcaSessionId !== null) {
    return records?.getRecord(orcaSessionId)?.location.workspaceId
  }
  return terminalHandle === null
    ? null
    : runtime.parts.records.getTerminalWorktreeIdForHandle(terminalHandle)
}

function workspaceFields(
  runtime: OrcaRuntimeService,
  workspaceId: string
): Pick<RunCoordinator, 'repoId' | 'worktreePath'> {
  const worktree = splitWorktreeIdForFilesystem(workspaceId)
  if (worktree) {
    return worktree
  }
  const folderId = folderIdOfSelector(workspaceId)
  const store = runtime.parts.host.peekStore()
  if (folderId === undefined || !store) {
    return {}
  }
  // Two hosts can hold one folder id; naming either one's path would be a guess.
  const folder = resolveQualifiedFolderWorkspaceResult(
    {
      folderWorkspaces: store.getFolderWorkspaces(),
      projectGroups: store.getProjectGroups(),
      repos: store.getRepos()
    },
    folderId
  )
  return folder.kind === 'selected' ? { worktreePath: folder.value.workspace.folderPath } : {}
}
