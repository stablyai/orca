import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { editorModelSiblingTabs } from './editor-code-view-tab'
import type { FileWriteResult } from '../../../../../../shared/file-write/file-write-disk-precondition'
import type { LocalFileAccess } from '../../../../../../shared/file-access/local-file-access'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { writeRuntimeFile } from '@/runtime/files/mutations/runtime-file-mutation-client'
import { writeRuntimeTerminalArtifactFile } from '@/runtime/files/grants/runtime-terminal-artifact-write'
import { getRelativePathInsideWorktree } from '@/runtime/files/runtime-file-routing'
import { chatScratchFileAddress } from '@/runtime/files/addressing/runtime-chat-scratch-file-address'
import { grantRestoredHostFile } from '../../file-ownership/restored-host-file-grant'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  captureEditorViewEditGeneration,
  type EditorDiscardGeneration
} from '../flush/editor-discard-epoch'

export { editorModelSiblingTabs }

/** Only overwrite grants disk-conflict consent; convert grants non-UTF-8 conversion consent. Other explicit saves remain guarded. */
export type EditorSaveTrigger = 'autosave' | 'user' | 'convert' | 'restart' | 'overwrite'

/** Only written counts as saved; refusals return a reason and write errors reject. */
export type EditorSaveResult = 'written' | 'blocked-stale' | 'not-utf8' | 'failed'

export const EDITOR_STALE_SAVE_MESSAGE =
  'This file changed on disk since your edits. Use the banner to compare, reload, or overwrite.'

export const EDITOR_NOT_UTF8_SAVE_MESSAGE = "This file isn't UTF-8 text, so it wasn't saved."

/** Require a known baseline or explicit overwrite; older hosts fall back to client compare-before-write. */
export type EditorSavePrecondition =
  | { kind: 'guarded'; signature: string; allowMissing: boolean; requireLosslessUtf8?: boolean }
  | { kind: 'explicit-overwrite' }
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

export function editorSavePrecondition(
  file: OpenFile,
  trigger: EditorSaveTrigger
): EditorSavePrecondition {
  // Only banner Overwrite grants consent to replace a known disk change.
  if (trigger === 'overwrite') {
    return { kind: 'explicit-overwrite' }
  }
  const baseline = file.lastKnownDiskSignature
  if (baseline === undefined) {
    return { kind: 'blocked', reason: 'no-baseline' }
  }
  // Autosave must not resurrect deleted files; explicit saves may.
  return {
    kind: 'guarded',
    signature: baseline,
    allowMissing: trigger !== 'autosave',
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
      expectedEnvironmentPairingRevision
    )
    // Why: refuse rather than mark the tab read-only, which would drop its draft from the session.
    if (restored.readOnly) {
      throw new Error('This host opens the file read-only.')
    }
    onRenewed(restored.grantId)
    return { grantId: restored.grantId, onRenewed, expectedEnvironmentPairingRevision }
  })()
}

export function writeEditorSave(
  context: RuntimeFileOperationArgs,
  filePath: string,
  content: string,
  access: LocalFileAccess | undefined,
  write: EditorSaveWrite,
  beforeSend?: () => void,
  grant?: EditorSaveGrant | Promise<EditorSaveGrant>
): Promise<FileWriteResult> {
  const precondition =
    write.kind === 'guarded'
      ? {
          expectedSignature: write.signature,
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
        onGrantRenewed: resolved.onRenewed,
        expectedEnvironmentPairingRevision: resolved.expectedEnvironmentPairingRevision
      })
    )
  }
  return writeRuntimeFile(context, filePath, content, access, precondition, beforeSend)
}

type PendingRestamp = {
  read: Promise<void>
  generation: EditorDiscardGeneration
  finished: PromiseWithResolvers<void>
}

const pendingBaselineRestamps = new Map<string, PendingRestamp>()

function pendingRestamp(fileId: string): PendingRestamp | undefined {
  const pending = pendingBaselineRestamps.get(fileId)
  return pending?.generation.discarded ? undefined : pending
}

/** An explicit reload or a completed save supersedes a Keep My Edits read in flight. */
export function noteEditorBaselineWrite(fileId: string): void {
  pendingBaselineRestamps.get(fileId)?.finished.resolve()
  pendingBaselineRestamps.delete(fileId)
}

export function isEditorBaselineRestampSuperseded(fileId: string, read: Promise<void>): boolean {
  return pendingRestamp(fileId)?.read !== read
}

/** Saves through any view of the buffer wait for the latest Keep My Edits read. */
export function trackEditorBaselineRestamp(fileId: string, restamp: Promise<void>): void {
  noteEditorBaselineWrite(fileId)
  const entry = {
    read: restamp,
    generation: captureEditorViewEditGeneration(fileId),
    finished: Promise.withResolvers<void>()
  }
  pendingBaselineRestamps.set(fileId, entry)
  void restamp.then(() => {
    if (pendingBaselineRestamps.get(fileId) === entry) {
      noteEditorBaselineWrite(fileId)
    }
  })
}

export function isEditorBaselinePending(state: AppState, file: OpenFile): boolean {
  return (
    pendingBaselineRestamps.size > 0 &&
    editorModelSiblingTabs(state, file).some((tab) => pendingRestamp(tab.id) !== undefined)
  )
}

export async function waitForEditorBaselineRestamp(fileId: string): Promise<void> {
  let pending = pendingRestamp(fileId)
  while (pending) {
    await pending.finished.promise
    pending = pendingRestamp(fileId)
  }
}
