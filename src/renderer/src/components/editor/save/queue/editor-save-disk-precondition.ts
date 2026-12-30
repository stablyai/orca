import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { editorModelSiblingTabs } from '@/lib/editor/monaco/editor-code-view-tab'
import type { FileWriteResult } from '../../../../../../shared/file-write/file-write-disk-precondition'
import type { LocalFileAccess } from '../../../../../../shared/file-access/local-file-access'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { writeRuntimeFile } from '@/runtime/files/mutations/runtime-file-mutation-client'
import { writeRuntimeTerminalArtifactFile } from '@/runtime/files/grants/runtime-terminal-artifact-write'
import { getRelativePathInsideWorktree } from '@/runtime/files/runtime-file-routing'
import { chatScratchFileAddress } from '@/runtime/files/addressing/runtime-chat-scratch-file-address'
import { grantRestoredHostFile } from '../../file-ownership/restored-host-file-grant'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getOwnerChangedMessage } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import type { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { observeRemoteOutcome } from '@/diagnostics/telemetry/remote-outcome-telemetry'

export type EditorSaveOperation = ReturnType<typeof acquireEditorFileOperation>

export function isEditorSaveOwnerChangedError(error: unknown): error is Error {
  return error instanceof Error && error.message === getOwnerChangedMessage()
}

export function observeRemoteEditorSaveOutcome(
  outcome:
    | {
        kind: 'written'
        operation: EditorSaveOperation
        beforeConnectionGeneration: number | null
        discarded?: boolean
      }
    | { kind: 'error'; error: unknown; isRemote: boolean }
): void {
  if (outcome.kind === 'error') {
    if (outcome.isRemote && isEditorSaveOwnerChangedError(outcome.error)) {
      observeRemoteOutcome('editor_save_owner_changed')
    }
    return
  }
  if (
    outcome.operation.context.target.kind === 'environment' &&
    !outcome.discarded &&
    outcome.operation.activeConnectionGeneration() !== outcome.beforeConnectionGeneration
  ) {
    observeRemoteOutcome('editor_save_wake_ok')
  }
}

export { editorModelSiblingTabs }

/** Only overwrite grants disk-conflict consent; convert grants non-UTF-8 conversion consent. Other explicit saves remain guarded. */
export type EditorSaveTrigger =
  | 'autosave'
  | 'stage'
  | 'user'
  | 'convert'
  | 'restart'
  | 'overwrite'
  | 'overwrite-convert'

/** Only written counts as saved; refusals return a reason and write errors reject. */
export type EditorSaveResult = 'written' | 'blocked-stale' | 'not-utf8' | 'failed'

export const EDITOR_NOT_SAVED_MESSAGE = "The file wasn't saved. Try saving again."

export const EDITOR_STALE_SAVE_MESSAGE =
  'This file changed on disk since your edits. Use the banner to compare, reload, or overwrite.'

export const EDITOR_NOT_UTF8_SAVE_MESSAGE = "This file isn't UTF-8 text, so it wasn't saved."

export function editorSaveRefusalMessage(result: EditorSaveResult | undefined): string {
  return result === 'blocked-stale'
    ? EDITOR_STALE_SAVE_MESSAGE
    : result === 'not-utf8'
      ? EDITOR_NOT_UTF8_SAVE_MESSAGE
      : EDITOR_NOT_SAVED_MESSAGE
}

/** Require a known baseline or explicit overwrite; older hosts fall back to client compare-before-write. */
export type EditorSavePrecondition =
  | {
      kind: 'guarded'
      signature: string
      decodeUtf16Bom?: boolean
      allowMissing: boolean
      requireLosslessUtf8?: boolean
    }
  | { kind: 'explicit-overwrite'; convertToUtf8: boolean }
  | { kind: 'blocked'; reason: 'no-baseline' }

export type EditorSaveWrite = Exclude<EditorSavePrecondition, { kind: 'blocked' }>

export function isEditorModelDirty(state: AppState, file: OpenFile): boolean {
  return editorModelSiblingTabs(state, file).some((tab) => tab.isDirty)
}

export function editorModelDraftHolder(state: AppState, file: OpenFile): OpenFile | undefined {
  return editorModelSiblingTabs(state, file).find(
    (tab) => tab.isDirty && state.editorDrafts[tab.id] !== undefined
  )
}

/** Advance the record’s shared baseline and return sibling views whose baseline changed. */
export function setEditorDiskBaseline(
  state: AppState,
  fileId: string,
  signature: string | undefined
): OpenFile[] {
  const file = state.openFiles.find((openFile) => openFile.id === fileId)
  if (!file) {
    return []
  }
  const moved = editorModelSiblingTabs(state, file).filter(
    (tab) => tab.id !== fileId && tab.lastKnownDiskSignature !== signature
  )
  state.setLastKnownDiskSignature(fileId, signature)
  return moved
}

/** Only a save the user asked for may bring a deleted file back. */
export function mayRecreateDeletedFile(trigger: EditorSaveTrigger): boolean {
  return trigger !== 'autosave' && trigger !== 'stage'
}

export function editorSavePrecondition(
  file: OpenFile,
  trigger: EditorSaveTrigger
): EditorSavePrecondition {
  // Only banner Overwrite grants consent to replace a known disk change.
  if (trigger === 'overwrite' || trigger === 'overwrite-convert') {
    return { kind: 'explicit-overwrite', convertToUtf8: trigger === 'overwrite-convert' }
  }
  const baseline = file.lastKnownDiskSignature
  if (baseline === undefined) {
    return { kind: 'blocked', reason: 'no-baseline' }
  }
  return {
    kind: 'guarded',
    signature: baseline,
    decodeUtf16Bom: true,
    allowMissing: mayRecreateDeletedFile(trigger),
    // Only confirmed conversion may replace bytes that failed UTF-8 decoding.
    requireLosslessUtf8: trigger !== 'convert'
  }
}

/** The tab's host grant for a file outside every workspace; a renewed grant is kept on the tab. */
export type EditorSaveGrant = {
  grantId: string
  onRenewed: (grantId: string) => void
  /** Captured before any await so a same-id re-pair cannot retarget the save. */
  expectedEnvironmentPairingRevision?: number
}

/** Sync unless a restored tab must ask its host, so ordinary saves gain no await before their pairing pin. */
export function editorSaveGrant(
  file: OpenFile,
  context: RuntimeFileOperationArgs,
  getState: () => Pick<AppState, 'setTerminalArtifactGrant'>
): EditorSaveGrant | Promise<EditorSaveGrant> | undefined {
  const onRenewed = (renewed: string): void => getState().setTerminalArtifactGrant(file.id, renewed)
  const expectedEnvironmentPairingRevision =
    context.target.kind === 'environment'
      ? captureRuntimeEnvironmentRequestRevision(context.target.environmentId)
      : undefined
  if (file.terminalArtifactGrantId) {
    return { grantId: file.terminalArtifactGrantId, onRenewed, expectedEnvironmentPairingRevision }
  }
  // Why: grants are never persisted, so a restored tab that never loaded asks its host before saving.
  if (
    context.target.kind !== 'environment' ||
    file.relativePath !== file.filePath ||
    getRelativePathInsideWorktree(context.worktreePath, file.filePath) !== null ||
    chatScratchFileAddress(file.filePath)
  ) {
    return undefined
  }
  const target = context.target
  return (async () => {
    const restored = await grantRestoredHostFile(
      target,
      context.worktreeId,
      file.filePath,
      expectedEnvironmentPairingRevision,
      true
    )
    // Why: refuse rather than mark the tab read-only, which would drop its draft from the session.
    if (restored.readOnly) {
      throw new Error('This host opens the file read-only.')
    }
    onRenewed(restored.grantId)
    return { grantId: restored.grantId, onRenewed, expectedEnvironmentPairingRevision }
  })()
}

/** Why the text, not the disk: U+FFFD stands for bytes the tab couldn't read, whatever the file holds now. */
export function hasUnreadableText(content: string): boolean {
  return content.includes('\uFFFD')
}

export function writeEditorSave(
  context: RuntimeFileOperationArgs,
  filePath: string,
  content: string,
  access: LocalFileAccess | undefined,
  write: EditorSaveWrite,
  beforeSend?: (provenRuntimeId?: string) => void,
  grant?: EditorSaveGrant | Promise<EditorSaveGrant>
): Promise<FileWriteResult> {
  if (write.kind === 'explicit-overwrite' && !write.convertToUtf8 && hasUnreadableText(content)) {
    return Promise.resolve({ ok: false, diskConflict: 'not-utf8' })
  }
  const precondition =
    write.kind === 'guarded'
      ? {
          expectedSignature: write.signature,
          ...(write.decodeUtf16Bom ? { decodeUtf16Bom: true } : {}),
          allowMissing: write.allowMissing,
          ...(write.requireLosslessUtf8 ? { requireLosslessUtf8: true } : {})
        }
      : undefined
  if (grant) {
    // Why: a granted host file must never fall through to a write of this computer's same path.
    if (context.target.kind !== 'environment' || !context.worktreeId) {
      throw new Error('This file belongs to a host that is no longer this tab’s owner.')
    }
    const target = context.target
    const worktreeId = context.worktreeId
    return Promise.resolve(grant).then((resolved) =>
      writeRuntimeTerminalArtifactFile({
        target,
        worktreeId,
        absolutePath: filePath,
        grantId: resolved.grantId,
        content,
        precondition,
        beforeSend,
        expectedEnvironmentRuntimeId: context.expectedEnvironmentRuntimeId,
        onGrantRenewed: resolved.onRenewed,
        expectedEnvironmentPairingRevision: resolved.expectedEnvironmentPairingRevision
      })
    )
  }
  return writeRuntimeFile(context, filePath, content, access, precondition, beforeSend, {
    recoverLostReply: true
  })
}

// Release both markers when the pending Keep My Edits read settles.
const pendingBaselineRestamps = new Map<string, Promise<void>>()
const supersededBaselineRestamps = new Set<string>()

/** Prevent an older Keep My Edits read from restamping a newer write’s baseline. */
export function noteEditorBaselineWrite(fileId: string): void {
  if (pendingBaselineRestamps.has(fileId)) {
    supersededBaselineRestamps.add(fileId)
  }
}

export function isEditorBaselineRestampSuperseded(fileId: string): boolean {
  return supersededBaselineRestamps.has(fileId)
}

/** Registers Keep My Edits' disk read so saves of that tab wait for its new baseline. */
export function trackEditorBaselineRestamp(fileId: string, restamp: Promise<void>): void {
  const tracked = restamp.catch(() => undefined)
  pendingBaselineRestamps.set(fileId, tracked)
  supersededBaselineRestamps.delete(fileId)
  void tracked.then(() => {
    if (pendingBaselineRestamps.get(fileId) === tracked) {
      pendingBaselineRestamps.delete(fileId)
      supersededBaselineRestamps.delete(fileId)
    }
  })
}

export function waitForEditorBaselineRestamp(fileId: string): Promise<void> {
  return pendingBaselineRestamps.get(fileId) ?? Promise.resolve()
}
