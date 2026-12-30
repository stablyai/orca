import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import type { RuntimeFileReadChunkResult } from '../../../../../shared/file-content/runtime-file-read'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { validateFileRangeRequest } from '../../../../../shared/file-content/file-range-read'
import type { RuntimeFileReadArgs } from '../runtime-file-client-types'
import type { PathStat } from '../../../../../shared/file-access/path-stat'
import {
  assertExternalSshReadOwnership,
  workspaceOrScratchFileAddress
} from '../runtime-file-routing'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { decodeBase64Bytes } from '@/lib/base64-bytes'
import {
  remoteFileRequest,
  type RemoteFileLocator
} from '../../../../../shared/file-access/remote-file-locator'

/** A file on a paired runtime, addressed the way its host's `files.*` methods expect. */
export type RuntimeRemoteFileAddress = {
  target: Extract<RuntimeClientTarget, { kind: 'environment' }>
  worktree: string
  /** Pins a multi-call read to one pairing, so a re-pair cannot switch hosts mid-read. */
  expectedEnvironmentPairingRevision?: number
} & RemoteFileLocator

/** The paired-runtime address for a read, or null when this client reads the file itself. */
export function rangeReadTarget(args: RuntimeFileReadArgs): RuntimeRemoteFileAddress | null {
  assertExternalSshReadOwnership(args.target, args.connectionId, args.expectedExternalSshTargetId)
  const target = args.target
  if (target.kind !== 'environment') {
    return null
  }
  if (!args.worktreeId) {
    throw new Error('Remote file has no owning runtime worktree')
  }
  const worktree = toRuntimeWorktreeSelector(args.worktreeId)
  // Why: a caller that pinned its pairing keeps every later call on that host.
  const pairing =
    args.expectedEnvironmentPairingRevision === undefined
      ? {}
      : { expectedEnvironmentPairingRevision: args.expectedEnvironmentPairingRevision }
  if (args.terminalArtifactGrantId) {
    return {
      target,
      worktree,
      grantId: args.terminalArtifactGrantId,
      absolutePath: args.filePath,
      ...pairing
    }
  }
  const address = workspaceOrScratchFileAddress(args.worktreeId, args.relativePath, args.filePath)
  if (!address) {
    throw new Error('Remote file is outside the owning runtime worktree')
  }
  return {
    target,
    worktree: address.worktreeSelector,
    relativePath: address.relativePath,
    ...pairing
  }
}

export type RuntimeFileSnapshot = PathStat & { ctime?: number }

export function statRemoteRuntimeFile(
  remote: RuntimeRemoteFileAddress,
  beforeSend?: () => void
): Promise<RuntimeFileSnapshot> {
  const { method, params } = remoteFileRequest(remote.worktree, remote, 'stat')
  return callRuntimeRpc<RpcResultByMethod[typeof method]>(remote.target, method, params, {
    timeoutMs: 15_000,
    beforeSend,
    expectedEnvironmentPairingRevision: remote.expectedEnvironmentPairingRevision
  })
}

export function readRemoteRuntimeFileChunk(
  remote: RuntimeRemoteFileAddress,
  offset: number,
  length: number,
  chatImage = false
): Promise<RuntimeFileReadChunkResult> {
  const { method, params } = remoteFileRequest(remote.worktree, remote, 'readChunk')
  return callRuntimeRpc<RpcResultByMethod[typeof method]>(
    remote.target,
    method,
    { ...params, offset, length },
    {
      timeoutMs: 60_000,
      chatImage,
      expectedEnvironmentPairingRevision: remote.expectedEnvironmentPairingRevision
    }
  )
}

export async function statRuntimeReadTarget(
  args: RuntimeFileReadArgs
): Promise<RuntimeFileSnapshot> {
  const remote = rangeReadTarget(args)
  if (!remote) {
    return window.api.fs.stat({
      filePath: args.filePath,
      connectionId: args.connectionId,
      access: args.access,
      ...(args.wakeWslDistro && !args.connectionId ? { wakeWslDistro: true } : {})
    })
  }
  return statRemoteRuntimeFile(remote)
}

/** One raw `readChunk` reply, from this client's own file system or the owning runtime. */
export function readRuntimeFileChunk(
  args: RuntimeFileReadArgs,
  remote: RuntimeRemoteFileAddress | null,
  offset: number,
  length: number
): Promise<RuntimeFileReadChunkResult> {
  return remote
    ? readRemoteRuntimeFileChunk(remote, offset, length)
    : window.api.fs.readFileChunk({
        filePath: args.filePath,
        connectionId: args.connectionId,
        access: args.access,
        offset,
        length,
        ...(args.wakeWslDistro && !args.connectionId ? { wakeWslDistro: true } : {})
      })
}

export async function readRuntimeFileRange(
  args: RuntimeFileReadArgs,
  offset: number,
  length: number
): Promise<Uint8Array<ArrayBuffer>> {
  validateFileRangeRequest(offset, length)
  const remote = rangeReadTarget(args)
  let result: RuntimeFileReadChunkResult
  try {
    result = await readRuntimeFileChunk(args, remote, offset, length)
  } catch (error) {
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_251)) {
      throw new Error(
        'Large CSV previews require a newer Orca server. Update the server and retry.'
      )
    }
    throw error
  }
  const bytes = decodeBase64Bytes(result.contentBase64)
  if (bytes.length !== result.bytesRead || bytes.length > length || bytes.length === 0) {
    throw new Error('File changed or returned an invalid CSV chunk. Reload the preview.')
  }
  return bytes
}
