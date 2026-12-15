import type {
  AiVaultAgent,
  AiVaultScanIssue,
  AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { extractString } from '../../../../shared/text/trimmed-string'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import type { TranscriptMessage } from '../../transcripts/session-transcript-consumers'

export type TopoJournalDiscoveryRow = {
  sessionId: string
  nativeId: string | null
  agent: AiVaultAgent
  cwd: string | null
  mtimeMs: number
  lastSequence: number
}

export type TopoJournalDiscoverValue = {
  rows: TopoJournalDiscoveryRow[]
  issues: AiVaultScanIssue[]
}

export type TopoJournalCaptureResume = {
  afterSequence: number
  prefixHash: string
}

export type TopoJournalCaptureValue = {
  session: AiVaultSession | null
  messages: TranscriptMessage[]
  mode: 'append' | 'replace'
  committedSequence: number
  prefixHash?: string
}

export type TopoJournalDiscoverRequest = {
  id: number
  kind: 'topoJournalDiscover'
  dbPath: string
  folderWorkspacePathsById?: Readonly<Record<string, string>>
}

export type TopoJournalParseRequest = {
  id: number
  kind: 'topoJournalParse'
  dbPath: string
  topoSessionId: string
  platform: NodeJS.Platform
  fullFirstUserPrompt?: boolean
  folderWorkspacePathsById?: Readonly<Record<string, string>>
}

export type TopoJournalCaptureRequest = {
  id: number
  kind: 'topoJournalCapture'
  dbPath: string
  topoSessionId: string
  platform: NodeJS.Platform
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  resume?: TopoJournalCaptureResume
}

export type TopoJournalSqliteRequest =
  | TopoJournalDiscoverRequest
  | TopoJournalParseRequest
  | TopoJournalCaptureRequest

export type TopoJournalSqliteResponse =
  | {
      id: number
      ok: true
      kind: 'topoJournalDiscover'
      value: TopoJournalDiscoverValue
      maxSnapshotMs?: number
    }
  | {
      id: number
      ok: true
      kind: 'topoJournalParse'
      value: AiVaultSession | null
      maxSnapshotMs?: number
    }
  | {
      id: number
      ok: true
      kind: 'topoJournalCapture'
      value: TopoJournalCaptureValue
      maxSnapshotMs?: number
    }
  | { id: number; ok: false; error: string; maxSnapshotMs?: number }

export function isTopoJournalSqliteRequest(request: {
  kind: string
}): request is TopoJournalSqliteRequest {
  return (
    request.kind === 'topoJournalDiscover' ||
    request.kind === 'topoJournalParse' ||
    request.kind === 'topoJournalCapture'
  )
}

export function resolveTopoJournalRecordCwd(
  launchDirectory: string | null,
  workspaceId: string | null,
  workspaceKind: string | null,
  folderWorkspacePathsById?: Readonly<Record<string, string>>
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
  return splitWorktreeIdForFilesystem(workspaceId)?.worktreePath ?? null
}
