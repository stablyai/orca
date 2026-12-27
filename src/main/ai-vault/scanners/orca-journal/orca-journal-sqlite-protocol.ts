import type {
  AiVaultAgent,
  AiVaultScanIssue,
  AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { extractString } from '../../../../shared/text/trimmed-string'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import type { TranscriptMessage } from '../../transcripts/session-transcript-consumers'

export type OrcaJournalDiscoveryRow = {
  sessionId: string
  nativeId: string | null
  agent: AiVaultAgent
  cwd: string | null
  mtimeMs: number
  lastSequence: number
  /** The user moved this chat to another project; its native transcript is under the old folder. */
  moved: boolean
}

export type OrcaJournalDiscoverValue = {
  rows: OrcaJournalDiscoveryRow[]
  issues: AiVaultScanIssue[]
}

export type OrcaJournalCaptureResume = {
  afterSequence: number
  prefixHash: string
}

export type OrcaJournalCaptureValue = {
  session: AiVaultSession | null
  messages: TranscriptMessage[]
  mode: 'append' | 'replace'
  committedSequence: number
  prefixHash?: string
}

export type OrcaJournalDiscoverRequest = {
  id: number
  kind: 'orcaJournalDiscover'
  dbPath: string
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  taskFolderRootsByWorkspaceId?: Readonly<Record<string, string>>
}

export type OrcaJournalParseRequest = {
  id: number
  kind: 'orcaJournalParse'
  dbPath: string
  orcaSessionId: string
  platform: NodeJS.Platform
  fullFirstUserPrompt?: boolean
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  taskFolderRootsByWorkspaceId?: Readonly<Record<string, string>>
}

export type OrcaJournalCaptureRequest = {
  id: number
  kind: 'orcaJournalCapture'
  dbPath: string
  orcaSessionId: string
  platform: NodeJS.Platform
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  taskFolderRootsByWorkspaceId?: Readonly<Record<string, string>>
  resume?: OrcaJournalCaptureResume
}

export type OrcaJournalHoldsChatsRequest = {
  id: number
  kind: 'orcaJournalHoldsChats'
  dbPath: string
}

export type OrcaJournalSqliteRequest =
  | OrcaJournalDiscoverRequest
  | OrcaJournalParseRequest
  | OrcaJournalCaptureRequest
  | OrcaJournalHoldsChatsRequest

export type OrcaJournalSqliteResponse =
  | {
      id: number
      ok: true
      kind: 'orcaJournalDiscover'
      value: OrcaJournalDiscoverValue
      maxSnapshotMs?: number
    }
  | {
      id: number
      ok: true
      kind: 'orcaJournalParse'
      value: AiVaultSession | null
      maxSnapshotMs?: number
    }
  | {
      id: number
      ok: true
      kind: 'orcaJournalCapture'
      value: OrcaJournalCaptureValue
      maxSnapshotMs?: number
    }
  | {
      id: number
      ok: true
      kind: 'orcaJournalHoldsChats'
      value: boolean
      maxSnapshotMs?: number
    }
  | { id: number; ok: false; error: string; maxSnapshotMs?: number }

export function isOrcaJournalSqliteRequest(request: {
  kind: string
}): request is OrcaJournalSqliteRequest {
  return (
    request.kind === 'orcaJournalDiscover' ||
    request.kind === 'orcaJournalParse' ||
    request.kind === 'orcaJournalCapture' ||
    request.kind === 'orcaJournalHoldsChats'
  )
}

export function resolveOrcaJournalRecordCwd(
  launchDirectory: string | null,
  workspaceId: string | null,
  workspaceKind: string | null,
  folderWorkspacePathsById?: Readonly<Record<string, string>>,
  taskFolderRootsByWorkspaceId?: Readonly<Record<string, string>>
): string | null {
  if (launchDirectory) {
    return launchDirectory
  }
  if (!workspaceId) {
    return null
  }
  if (workspaceKind === 'folder') {
    return extractString(folderWorkspacePathsById?.[workspaceId])
  }
  return (
    extractString(taskFolderRootsByWorkspaceId?.[workspaceId]) ??
    splitWorktreeIdForFilesystem(workspaceId)?.worktreePath ??
    null
  )
}
