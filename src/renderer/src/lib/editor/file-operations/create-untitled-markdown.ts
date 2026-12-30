import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import {
  createRuntimePath,
  deleteRuntimePath,
  writeRuntimeFile
} from '../../../runtime/files/mutations/runtime-file-mutation-client'
import { runtimePathExists } from '../../../runtime/files/metadata/runtime-file-metadata-client'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import {
  applyMarkdownTemplatePlaceholders,
  getMarkdownTemplateTitleForFileName,
  listMarkdownDocumentTemplates,
  readMarkdownDocumentTemplateContent,
  type MarkdownDocumentTemplate
} from '../markdown/documents/markdown-document-templates'
import { requestMarkdownTemplateSelection } from '../markdown/documents/markdown-template-picker-request'
import { clampUtf8TextPrefix, getUtf8ByteLength } from '../../../../../shared/text/utf8-byte-limits'
import { basename, joinPath } from '../../path'
import type { EditorFileOperationProvenance } from './editor-file-operation-provenance'
import { getDiskBaselineSignature } from '../../../../../shared/file-write/disk-baseline-signature'

export type UntitledMarkdownFileInfo = {
  filePath: string
  relativePath: string
  worktreeId: string
  language: string
  isUntitled: true
  deleteUntouchedOnClose?: boolean
  newlyCreatedUntitled?: true
  mode: 'edit'
  operationProvenance?: EditorFileOperationProvenance
}

const MAX_ATTEMPTS = 100

type CreateUntitledMarkdownOptions = {
  template?: MarkdownDocumentTemplate
  /** Recovered text goes into a new `<name> (recovered)<ext>` file, or `(recovered from <from>)`, never the original path; without content the file starts empty for a caller-held draft. */
  recoveredDocument?: { originalPath: string; content?: string; from?: string }
  /** A plugin's new-file type: `untitled<extension>` seeded with its template text, unchanged. */
  newFile?: { extension: string; content: string }
  now?: Date
  operationProvenance?: EditorFileOperationProvenance
  expectedSshTargetId?: string
  expectedSshConnectionGeneration?: number
  expectedExecutionHostId?: 'local' | `ssh:${string}`
  assertOperationCurrent?: () => void
  isCurrentRequest?: () => boolean
}

/** Create a file and return openFile metadata; throw permission/collision exhaustion errors so callers cannot silently drop failures. */
export async function createUntitledMarkdownFile(
  worktreePath: string,
  worktreeId: string,
  connectionId: string | undefined,
  target: RuntimeClientTarget,
  options: CreateUntitledMarkdownOptions = {}
): Promise<UntitledMarkdownFileInfo> {
  const recovered = options.recoveredDocument
  const newFile = options.newFile
  const fileNameFor = recovered
    ? recoveredFileName(recovered.originalPath, recovered.from)
    : untitledFileNameWith(newFile?.extension ?? '.md')
  const context = {
    target,
    worktreeId,
    worktreePath,
    connectionId,
    expectedExecutionHostId: options.expectedExecutionHostId,
    expectedSshTargetId: options.expectedSshTargetId,
    expectedSshConnectionGeneration: options.expectedSshConnectionGeneration
  }
  const assertCurrent = (): void => {
    if (options.isCurrentRequest?.() === false) {
      throw new Error('Untitled file request canceled')
    }
    if (options.operationProvenance) {
      requireOperationAssertion(options.assertOperationCurrent)()
    }
  }
  assertCurrent()
  const templateContent = options.template
    ? await readMarkdownDocumentTemplateContent(context, options.template)
    : null

  // Existence is only a hint: createFile uses wx, so retry EEXIST races with the next name. Probe via the same runtime/SSH-aware files API, never the local shell.
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const fileName = fileNameFor(attempt)
    const filePath = joinPath(worktreePath, fileName)

    assertCurrent()
    if (await runtimePathExists(context, filePath)) {
      continue
    }

    try {
      assertCurrent()
      await createRuntimePath(context, filePath, 'file')
      const content =
        recovered?.content ??
        (newFile ? newFile.content || null : null) ??
        (templateContent === null
          ? null
          : applyMarkdownTemplatePlaceholders(templateContent, {
              title: getMarkdownTemplateTitleForFileName(fileName),
              filename: fileName,
              now: options.now
            }))
      assertCurrent()
      if (content !== null) {
        let written: Awaited<ReturnType<typeof writeRuntimeFile>>
        try {
          // Why guarded: only the empty file this create made may be filled, never another writer's.
          written = await writeRuntimeFile(
            context,
            filePath,
            content,
            undefined,
            { expectedSignature: getDiskBaselineSignature('') },
            undefined,
            { recoverLostReply: true }
          )
        } catch (error) {
          assertCurrent()
          // Why: recovered text must never cost a file that replaced ours; a template leftover may go.
          if (!recovered && !options.isCurrentRequest) {
            // Nobody asked for this delete: a mapped drive's refusal leaves the file.
            await deleteRuntimePath(context, filePath, false, {
              permanent: isWslUncPath(filePath)
            }).catch(() => undefined)
          }
          throw error
        }
        assertCurrent()
        if (!written.ok) {
          continue
        }
      }

      const hasInitialContent =
        recovered?.content !== undefined || templateContent !== null || Boolean(newFile?.content)
      return {
        filePath,
        relativePath: fileName,
        worktreeId,
        language: detectLanguage(fileName),
        isUntitled: true,
        deleteUntouchedOnClose: hasInitialContent ? false : undefined,
        ...(recovered || hasInitialContent ? {} : { newlyCreatedUntitled: true as const }),
        operationProvenance: options.operationProvenance,
        mode: 'edit'
      }
    } catch (err) {
      const isEexist =
        err instanceof Error && (err.message.includes('EEXIST') || err.message.includes('exists'))
      if (isEexist && attempt < MAX_ATTEMPTS) {
        continue
      }
      throw err
    }
  }

  throw new Error(`Unable to create untitled markdown file after ${MAX_ATTEMPTS} attempts.`)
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
  assertOperationCurrent?: () => void,
  isCurrentRequest?: () => boolean
): Promise<UntitledMarkdownFileInfo | null> {
  if (isCurrentRequest?.() === false) {
    return null
  }
  if (operationProvenance) {
    requireOperationAssertion(assertOperationCurrent)()
  }
  const context = {
    target,
    worktreeId,
    worktreePath,
    connectionId,
    expectedExecutionHostId,
    expectedSshTargetId,
    expectedSshConnectionGeneration
  }
  const templates = await listMarkdownDocumentTemplates(context, worktreePath)
  if (isCurrentRequest?.() === false) {
    return null
  }
  const selection = await requestMarkdownTemplateSelection(templates)

  if (selection.type === 'cancel' || isCurrentRequest?.() === false) {
    return null
  }

  return createUntitledMarkdownFile(worktreePath, worktreeId, connectionId, target, {
    template: selection.type === 'template' ? selection.template : undefined,
    operationProvenance,
    expectedSshTargetId,
    expectedSshConnectionGeneration,
    expectedExecutionHostId,
    assertOperationCurrent,
    isCurrentRequest
  })
}

const GENERATED_UNTITLED_MARKDOWN_NAME = /^untitled(?:-\d+)?\.md$/i

/** Whether `filePath` has a generated `untitled.md` / `untitled-N.md` basename (excluding recovered or named files). */
export function isGeneratedUntitledMarkdownPath(filePath: string): boolean {
  return GENERATED_UNTITLED_MARKDOWN_NAME.test(basename(filePath))
}

function untitledFileNameWith(extension: string): (attempt: number) => string {
  return (attempt) => (attempt === 1 ? `untitled${extension}` : `untitled-${attempt}${extension}`)
}

const MAX_ORIGIN_LENGTH = 40
const MAX_FILE_NAME_BYTES = 255
const LAST_ATTEMPT_SUFFIX = ` ${MAX_ATTEMPTS}`

function recoveredFileName(originalPath: string, from = ''): (attempt: number) => string {
  const name = basename(originalPath)
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot) : ''
  const fit = (text: string, rest: string): string =>
    clampUtf8TextPrefix(text, MAX_FILE_NAME_BYTES - getUtf8ByteLength(rest))
  const stem = fit(
    (dot > 0 ? name.slice(0, dot) : name) || 'untitled',
    ` (recovered${LAST_ATTEMPT_SUFFIX})${ext}`
  )
  // Every host's file system must take the name.
  const safeFrom = [...from.replace(/[\\/:*?"<>|\s\p{Cc}]+/gu, ' ').trim()]
    .slice(0, MAX_ORIGIN_LENGTH)
    .join('')
  const origin = fit(safeFrom, `${stem} (recovered from ${LAST_ATTEMPT_SUFFIX})${ext}`).trim()
  const label = origin ? `recovered from ${origin}` : 'recovered'
  return (attempt) => `${stem} (${label}${attempt === 1 ? '' : ` ${attempt}`})${ext}`
}

/** Whether `name` is one recovered text of `originalPath` from `from` opens under, at any attempt. */
export function isRecoveredFileName(name: string, originalPath: string, from?: string): boolean {
  const nameOf = recoveredFileName(originalPath, from)
  return Array.from({ length: MAX_ATTEMPTS }, (_, index) => nameOf(index + 1)).includes(name)
}

function requireOperationAssertion(assertCurrent: (() => void) | undefined): () => void {
  if (!assertCurrent) {
    throw new Error("Couldn't verify which host owns this file. Reopen the file and try again.")
  }
  return assertCurrent
}
