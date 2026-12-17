import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { holdAutomaticChunkRecovery } from '@/app-shell/startup/lazy-chunk-recovery-guards'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { EditorFileOperationProvenance } from './editor-file-operation-provenance'
import type { MarkdownDocumentTemplate } from '../markdown/documents/markdown-document-templates'

export type UntitledMarkdownFileInfo = {
  filePath: string
  relativePath: string
  worktreeId: string
  language: string
  isUntitled: true
  deleteUntouchedOnClose?: boolean
  mode: 'edit'
  operationProvenance?: EditorFileOperationProvenance
}

export type CreateUntitledMarkdownOptions = {
  template?: MarkdownDocumentTemplate
  /** Recovered text goes into a new `<name> (recovered)<ext>` file, never the original path; without content the file starts empty for a caller-held draft. */
  recoveredDocument?: { originalPath: string; content?: string }
  /** A plugin's new-file type: `untitled<extension>` seeded with its template text, unchanged. */
  newFile?: { extension: string; content: string }
  now?: Date
  operationProvenance?: EditorFileOperationProvenance
  expectedSshTargetId?: string
  expectedSshConnectionGeneration?: number
  expectedExecutionHostId?: 'local' | `ssh:${string}`
  assertOperationCurrent?: () => void
}

async function loadUntitledFileCreation(
  worktreePath: string,
  worktreeId: string,
  connectionId: string | undefined,
  target: RuntimeClientTarget,
  options: CreateUntitledMarkdownOptions
) {
  const pairing = captureRuntimeTargetPairing(
    target,
    options.operationProvenance?.generation.runtimePairingRevision
  )
  const assertCurrent = (): void => {
    pairing.assertCurrent()
    if (options.operationProvenance) {
      requireOperationAssertion(options.assertOperationCurrent)()
    }
  }
  assertCurrent()
  const creation = await loadChunkWithRetry(() => import('./untitled-markdown-creation'), {
    reloadKey: 'create-untitled-file',
    canRecover: () => {
      try {
        assertCurrent()
        return true
      } catch {
        return false
      }
    }
  })
  const context = {
    target,
    expectedEnvironmentPairingRevision: pairing.revision,
    worktreePath,
    worktreeId,
    connectionId,
    expectedExecutionHostId: options.expectedExecutionHostId,
    expectedSshTargetId: options.expectedSshTargetId,
    expectedSshConnectionGeneration: options.expectedSshConnectionGeneration
  }
  return { creation, context, assertCurrent }
}

/** Create a file and return openFile metadata; throw permission/collision exhaustion errors so callers cannot silently drop failures. */
export async function createUntitledMarkdownFile(
  worktreePath: string,
  worktreeId: string,
  connectionId: string | undefined,
  target: RuntimeClientTarget,
  options: CreateUntitledMarkdownOptions = {}
): Promise<UntitledMarkdownFileInfo> {
  const release = options.recoveredDocument ? holdAutomaticChunkRecovery() : undefined
  try {
    const { creation, context, assertCurrent } = await loadUntitledFileCreation(
      worktreePath,
      worktreeId,
      connectionId,
      target,
      options
    )
    return await creation.createUntitledFile(context, options, assertCurrent)
  } finally {
    release?.()
  }
}

export async function createUntitledMarkdownFileWithTemplateSelection(
  worktreePath: string,
  worktreeId: string,
  connectionId: string | undefined,
  target: RuntimeClientTarget,
  operationProvenance?: EditorFileOperationProvenance,
  expectedSshConnectionGeneration?: number,
  expectedSshTargetId?: string,
  expectedExecutionHostId?: 'local' | `ssh:${string}`,
  assertOperationCurrent?: () => void
): Promise<UntitledMarkdownFileInfo | null> {
  const options = {
    operationProvenance,
    expectedSshTargetId,
    expectedSshConnectionGeneration,
    expectedExecutionHostId,
    assertOperationCurrent
  }
  const { creation, context, assertCurrent } = await loadUntitledFileCreation(
    worktreePath,
    worktreeId,
    connectionId,
    target,
    options
  )
  assertCurrent()
  const selection = await creation.selectTemplate(context, assertCurrent)
  if (selection.type === 'cancel') {
    return null
  }
  return creation.createUntitledFile(
    context,
    {
      ...options,
      template: selection.type === 'template' ? selection.template : undefined
    },
    assertCurrent
  )
}

function requireOperationAssertion(assertCurrent: (() => void) | undefined): () => void {
  if (!assertCurrent) {
    throw new Error("Couldn't verify which host owns this file. Reopen the file and try again.")
  }
  return assertCurrent
}
