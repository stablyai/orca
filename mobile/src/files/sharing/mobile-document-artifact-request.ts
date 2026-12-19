import type { ArtifactWriteRequest } from '../../../../src/shared/artifacts/artifacts'
import { fileArtifactSourceKey } from '../../../../src/shared/artifacts/file-artifact-source-key'
import {
  canonicalExecutionHostId,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import {
  getRuntimePathBasename,
  isPathInsideOrEqual,
  isRuntimePathAbsolute,
  resolveRuntimePath
} from '../../../../src/shared/file-access/cross-platform-path'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import { sessionWorktreeRecordRead } from '../../worktree/catalog/session-worktree-record-operations'

type Source = {
  worktreeId: string
  path: string
  name: string
  executionHostId?: ExecutionHostId | null
  content: string
  contentType: ArtifactWriteRequest['contentType']
}

export async function createMobileDocumentArtifactRequest(
  client: UnvalidatedRpcRequestPort,
  source: Source
): Promise<ArtifactWriteRequest> {
  let path = source.path
  let hostId = source.executionHostId
  if (!isRuntimePathAbsolute(path)) {
    const accepted = sessionWorktreeRecordRead.interpret(
      await sessionWorktreeRecordRead.request(
        client,
        { worktree: `id:${source.worktreeId}` },
        { failWhenDisconnected: true }
      )
    )
    const root = accepted.accepted ? accepted.value?.path : null
    if (!root || !isRuntimePathAbsolute(root)) {
      throw new Error('The document workspace path is unavailable')
    }
    path = resolveRuntimePath(root, path)
    if (!isPathInsideOrEqual(root, path)) {
      throw new Error('The document path is outside its workspace')
    }
    if (accepted.accepted) {
      hostId ??= normalizeExecutionHostId(accepted.value?.hostId)
    }
  }
  const executionHostId = canonicalExecutionHostId(hostId ?? 'local') ?? 'local'
  const host = parseExecutionHostId(executionHostId)
  return {
    sourceKey: fileArtifactSourceKey(
      {
        executionHostId,
        runtimeEnvironmentId: host?.kind === 'runtime' ? host.environmentId : null
      },
      path
    ),
    fileName: getRuntimePathBasename(path) || source.name,
    content: source.content,
    contentType: source.contentType
  }
}
