import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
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
  if (options.operationProvenance && !options.assertOperationCurrent) {
    throw new Error("Couldn't verify which host owns this file. Reopen the file and try again.")
  }
  const { target: guardedTarget, assertCurrent } = captureRuntimeTargetPairing(
    target,
    options.operationProvenance?.generation.runtimePairingRevision,
    options.assertOperationCurrent
  )
  assertCurrent()
  const creation = await loadChunkWithRetry(() => import('./untitled-markdown-creation'), {
    reloadKey: 'create-untitled-file',
    canRecover: () => false
  })
  assertCurrent()
  const context = {
    target: guardedTarget,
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
  const { creation, context, assertCurrent } = await loadUntitledFileCreation(
    worktreePath,
    worktreeId,
    connectionId,
    target,
    options
  )
  return creation.createUntitledFile(context, options, assertCurrent)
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
