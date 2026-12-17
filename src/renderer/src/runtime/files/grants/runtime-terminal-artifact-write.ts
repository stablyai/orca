import type { RuntimeFileReadResult } from '../../../../../shared/file-content/runtime-file-read'
import {
  compareDiskWritePrecondition,
  isConfirmedFileNotFoundError,
  FILE_WRITE_OK,
  FILE_WRITE_UNCHANGED,
  parseFileWriteResult,
  type FileWriteDiskPrecondition,
  type FileWriteResult
} from '../../../../../shared/file-write/file-write-disk-precondition'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import { assertRemoteWriteFitsOneRequest } from '../mutations/runtime-file-mutation-client'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import {
  isRenewableGrantError,
  pinTerminalArtifactGrantTarget,
  renewTerminalArtifactGrant,
  TERMINAL_ARTIFACT_WRITE_MAX_BYTES,
  type TerminalArtifactGrantTarget
} from './runtime-terminal-artifact-grant'

type GrantTarget = TerminalArtifactGrantTarget

type GrantedText = { content: string; decodedLegacy?: true }

/** The decoded text on the host, null when missing, undefined when not comparable text. */
async function readGrantedText(
  args: GrantTarget,
  grantId: string
): Promise<GrantedText | null | undefined> {
  try {
    const result = await callRuntimeRpc<RuntimeFileReadResult>(
      args.target,
      'files.readTerminalArtifact',
      {
        worktree: toRuntimeWorktreeSelector(args.worktreeId),
        grantId,
        absolutePath: args.absolutePath
      },
      {
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision: args.expectedEnvironmentPairingRevision
      }
    )
    return result.truncated
      ? undefined
      : {
          content: result.content,
          ...(result.decodedLegacy ? { decodedLegacy: true as const } : {})
        }
  } catch (error) {
    if (isRenewableGrantError(error)) {
      throw error
    }
    if (isConfirmedFileNotFoundError(error)) {
      return null
    }
    // Why: binary or oversized host text can't be compared, so it counts as changed.
    if (
      error instanceof RuntimeRpcCallError &&
      (error.message === 'binary_file' || error.message === 'file_too_large')
    ) {
      return undefined
    }
    throw error
  }
}

function isLostReply(error: unknown): boolean {
  return (
    !(error instanceof RuntimeRpcCallError) ||
    isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error))
  )
}

async function hostHoldsContent(
  args: GrantTarget & { content: string },
  grantId: string
): Promise<boolean> {
  // Why: decoded text with U+FFFD can't prove which bytes are on disk.
  const holds = (text: GrantedText | null | undefined): boolean =>
    text != null &&
    !text.decodedLegacy &&
    text.content === args.content &&
    !text.content.includes('\uFFFD')
  try {
    return holds(await readGrantedText(args, grantId))
  } catch (error) {
    if (!isRenewableGrantError(error)) {
      return false
    }
  }
  // Why: a dropped connection revokes the client's grants, so read back through a fresh one.
  try {
    const renewed = await renewTerminalArtifactGrant(args)
    return renewed !== null && holds(await readGrantedText(args, renewed.grantId))
  } catch {
    return false
  }
}

/** Saves a host file outside every workspace through its grant; never touches this computer's files. */
export async function writeRuntimeTerminalArtifactFile(
  unpinned: GrantTarget & {
    grantId: string
    content: string
    precondition?: FileWriteDiskPrecondition
    allowLegacyConversion?: boolean
    beforeSend?: () => void
    /** The tab keeps the renewed grant so later reads and saves skip renewal. */
    onGrantRenewed?: (grantId: string) => void
  }
): Promise<FileWriteResult> {
  const args = pinTerminalArtifactGrantTarget(unpinned)
  const allowLegacyConversion =
    args.allowLegacyConversion === true || args.precondition?.allowLegacyConversion === true
  if (new TextEncoder().encode(args.content).byteLength > TERMINAL_ARTIFACT_WRITE_MAX_BYTES) {
    throw new Error('This file is too large to save to its host (512 KB limit).')
  }
  // Why: escaping can push a smaller file past the host's inbound frame budget.
  assertRemoteWriteFitsOneRequest(args.content)
  const refusal = async (grantId: string | null): Promise<FileWriteResult | null> => {
    if (!args.precondition) {
      return null
    }
    const current = grantId === null ? null : await readGrantedText(args, grantId)
    // Why: a grant can only rewrite a file that exists; the host has no route to recreate one.
    if (current === null && args.precondition.allowMissing === true) {
      throw new Error(`${args.absolutePath} was deleted on its host; Orca can't recreate it there.`)
    }
    const comparison = compareDiskWritePrecondition(
      {
        ...args.precondition,
        ...(allowLegacyConversion ? { allowLegacyConversion: true as const } : {})
      },
      current === undefined ? undefined : (current?.content ?? null),
      args.content,
      current?.decodedLegacy
    )
    if (comparison === 'identical') {
      return FILE_WRITE_UNCHANGED
    }
    return comparison === null ? null : { ok: false, diskConflict: comparison }
  }
  const send = async (grantId: string): Promise<FileWriteResult> => {
    let sent = false
    let reply: unknown
    try {
      reply = await sendOnce(grantId, () => {
        args.beforeSend?.()
        sent = true
      })
    } catch (error) {
      // Why: the host refuses legacy bytes by error code; map it back to the conflict the editor prompts on.
      if (error instanceof RuntimeRpcCallError && error.message === 'not_utf8') {
        return { ok: false, diskConflict: 'not-utf8' }
      }
      // Why: only a sent write that lost its connection may have committed; a host refusal wrote nothing.
      if (!sent || !isLostReply(error) || !(await hostHoldsContent(args, grantId))) {
        throw error
      }
      return FILE_WRITE_OK
    }
    return parseFileWriteResult(reply)
  }
  const sendOnce = async (grantId: string, beforeSend: () => void): Promise<unknown> => {
    return await callRuntimeRpc<unknown>(
      args.target,
      'files.writeTerminalArtifact',
      {
        worktree: toRuntimeWorktreeSelector(args.worktreeId),
        grantId,
        absolutePath: args.absolutePath,
        content: args.content,
        ...(allowLegacyConversion ? { allowLegacyConversion: true } : {})
      },
      // Why: runs after connection setup, so a discard during it still stops the write.
      {
        timeoutMs: 15_000,
        beforeSend,
        expectedEnvironmentPairingRevision: args.expectedEnvironmentPairingRevision
      }
    )
  }
  try {
    return (await refusal(args.grantId)) ?? (await send(args.grantId))
  } catch (error) {
    if (!isRenewableGrantError(error)) {
      throw error
    }
  }
  // Why: the tab's grant lapsed or its file changed; a fresh grant and the same disk check decide.
  const renewed = await renewTerminalArtifactGrant(args)
  if (renewed?.readOnly) {
    throw new Error('This host opens the file read-only.')
  }
  if (renewed !== null) {
    args.onGrantRenewed?.(renewed.grantId)
  }
  const refused = await refusal(renewed?.grantId ?? null)
  if (refused) {
    return refused
  }
  if (renewed === null) {
    throw new Error(`File not found on its host: ${args.absolutePath}`)
  }
  return send(renewed.grantId)
}
