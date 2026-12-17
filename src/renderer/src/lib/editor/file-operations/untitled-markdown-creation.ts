import {
  createRuntimePath,
  writeRuntimeFile
} from '@/runtime/files/mutations/runtime-file-mutation-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { displayIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type {
  CreateUntitledMarkdownOptions,
  UntitledMarkdownFileInfo
} from './create-untitled-markdown'
import { runtimePathExists } from '../../../runtime/files/metadata/runtime-file-metadata-client'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import {
  applyMarkdownTemplatePlaceholders,
  getMarkdownTemplateTitleForFileName,
  listMarkdownDocumentTemplates,
  readMarkdownDocumentTemplateContent
} from '../markdown/documents/markdown-document-templates'
import { requestMarkdownTemplateSelection } from '../markdown/documents/markdown-template-picker-request'
import { basename, joinPath } from '../../path'
import { getDiskBaselineSignature } from '../../../../../shared/file-write/disk-baseline-signature'

type CreationContext = RuntimeFileOperationArgs & { worktreePath: string; worktreeId: string }

export async function selectTemplate(context: CreationContext, assertCurrent: () => void) {
  const templates = await listMarkdownDocumentTemplates(
    context,
    context.worktreePath,
    assertCurrent
  )
  assertCurrent()
  return requestMarkdownTemplateSelection(templates)
}

export async function createUntitledFile(
  context: CreationContext,
  options: CreateUntitledMarkdownOptions,
  assertCurrent: () => void
): Promise<UntitledMarkdownFileInfo> {
  const { worktreePath, worktreeId } = context
  assertCurrent()
  const recovered = options.recoveredDocument
  const newFile = options.newFile
  const fileNameFor = recovered
    ? recoveredFileName(recovered.originalPath)
    : untitledFileNameWith(newFile?.extension ?? '.md')
  const MAX_NUMBERED_NAMES = 100
  const MAX_ATTEMPTS = MAX_NUMBERED_NAMES + 3
  const templateContent = options.template
    ? await readMarkdownDocumentTemplateContent(context, options.template, assertCurrent)
    : null

  // Existence is only a hint: createFile uses wx, so retry EEXIST races with the next name. Probe via the same runtime/SSH-aware files API, never the local shell.
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    // Remote placeholders cannot be safely deleted on close. Keep exclusive creation beyond the numbered names.
    const fileName = fileNameFor(
      attempt <= MAX_NUMBERED_NAMES ? attempt : createNonSecureContextUuid()
    )
    const filePath = joinPath(worktreePath, fileName)

    assertCurrent()
    if (await runtimePathExists(context, filePath)) {
      continue
    }

    assertCurrent()
    try {
      await createRuntimePath(context, filePath, 'file')
    } catch (error) {
      if (
        error instanceof Error &&
        /EEXIST|already exists/i.test(error.message) &&
        attempt < MAX_ATTEMPTS
      ) {
        continue
      }
      throw error
    }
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
    if (content !== null) {
      try {
        assertCurrent()
        const written = await writeRuntimeFile(context, filePath, content, undefined, {
          expectedSignature: getDiskBaselineSignature('')
        })
        if (!written.ok) {
          continue
        }
      } catch (cause) {
        // Another writer may already own the path, so leave it intact.
        const reason = displayIpcErrorMessage(
          cause instanceof Error ? cause.message : String(cause)
        )
        throw new Error(
          `${reason ?? 'Write failed.'}\nAn empty file may remain at “${filePath}”.`,
          { cause }
        )
      }
    }

    assertCurrent()
    return {
      filePath,
      relativePath: fileName,
      worktreeId,
      language: detectLanguage(fileName),
      isUntitled: true,
      deleteUntouchedOnClose:
        recovered?.content !== undefined || templateContent !== null || newFile?.content
          ? false
          : undefined,
      operationProvenance: options.operationProvenance,
      mode: 'edit'
    }
  }

  throw new Error(`Unable to create untitled markdown file after ${MAX_ATTEMPTS} attempts.`)
}

function untitledFileNameWith(extension: string): (attempt: number | string) => string {
  return (attempt) => (attempt === 1 ? `untitled${extension}` : `untitled-${attempt}${extension}`)
}

function recoveredFileName(originalPath: string): (attempt: number | string) => string {
  const name = basename(originalPath)
  const dot = name.lastIndexOf('.')
  const stem = (dot > 0 ? name.slice(0, dot) : name) || 'untitled'
  const ext = dot > 0 ? name.slice(dot) : ''
  return (attempt) => `${stem} (recovered${attempt === 1 ? '' : ` ${attempt}`})${ext}`
}
