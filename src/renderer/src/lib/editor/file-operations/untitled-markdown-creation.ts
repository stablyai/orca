import {
  createRuntimePath,
  deleteRuntimePath,
  writeRuntimeFile
} from '@/runtime/files/mutations/runtime-file-mutation-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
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
  const { worktreePath, worktreeId, expectedEnvironmentPairingRevision: revision } = context
  assertCurrent()
  const recovered = options.recoveredDocument
  const newFile = options.newFile
  const fileNameFor = recovered
    ? recoveredFileName(recovered.originalPath)
    : untitledFileNameWith(newFile?.extension ?? '.md')
  const MAX_ATTEMPTS = 100
  const templateContent = options.template
    ? await readMarkdownDocumentTemplateContent(context, options.template, assertCurrent)
    : null

  // Existence is only a hint: createFile uses wx, so retry EEXIST races with the next name. Probe via the same runtime/SSH-aware files API, never the local shell.
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const fileName = fileNameFor(attempt)
    const filePath = joinPath(worktreePath, fileName)

    assertCurrent()
    if (await runtimePathExists(context, filePath, revision, assertCurrent)) {
      continue
    }

    try {
      assertCurrent()
      await createRuntimePath(context, filePath, 'file', assertCurrent)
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
        let written: Awaited<ReturnType<typeof writeRuntimeFile>>
        try {
          assertCurrent()
          // Why guarded: only the empty file this create made may be filled, never another writer's.
          written = await writeRuntimeFile(
            context,
            filePath,
            content,
            undefined,
            { expectedSignature: getDiskBaselineSignature('') },
            assertCurrent
          )
        } catch (error) {
          assertCurrent()
          // Why: recovered text must never cost a file that replaced ours; a template leftover may go.
          if (!recovered) {
            await deleteRuntimePath(context, filePath, undefined, {
              beforeSend: assertCurrent
            }).catch(() => undefined)
          }
          throw error
        }
        if (!written.ok) {
          continue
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

function untitledFileNameWith(extension: string): (attempt: number) => string {
  return (attempt) => (attempt === 1 ? `untitled${extension}` : `untitled-${attempt}${extension}`)
}

function recoveredFileName(originalPath: string): (attempt: number) => string {
  const name = basename(originalPath)
  const dot = name.lastIndexOf('.')
  const stem = (dot > 0 ? name.slice(0, dot) : name) || 'untitled'
  const ext = dot > 0 ? name.slice(dot) : ''
  return (attempt) => `${stem} (recovered${attempt === 1 ? '' : ` ${attempt}`})${ext}`
}
