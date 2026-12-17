import { createUntitledFileOnDisk } from './create-untitled-file-on-disk'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type {
  CreateUntitledMarkdownOptions,
  UntitledMarkdownFileInfo
} from './create-untitled-markdown'
import { initialContentForNewFile } from '../../../../../shared/editor/notebooks/new-ipynb-content'
import { isWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { readRuntimeDirectory } from '@/runtime/files/reads/runtime-directory-read'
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

  // Only local Trash can recover a placeholder filled by another writer during close.
  const defer =
    !recovered &&
    templateContent === null &&
    !newFile?.content &&
    !initialContentForNewFile(fileNameFor(1)) &&
    (context.target.kind === 'environment' ||
      context.connectionId ||
      context.expectedSshTargetId ||
      context.expectedExecutionHostId?.startsWith('ssh:') ||
      isWslUncPath(worktreePath))
  let occupied: Set<string> | undefined
  let skipNumbered = false
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (skipNumbered && attempt <= MAX_NUMBERED_NAMES) {
      continue
    }
    const fileName = fileNameFor(
      attempt <= MAX_NUMBERED_NAMES ? attempt : createNonSecureContextUuid()
    )
    const filePath = joinPath(worktreePath, fileName)

    assertCurrent()
    if (occupied?.has(fileName) || options.reservePath?.(filePath) === false) {
      continue
    }
    if (await runtimePathExists(context, filePath)) {
      if (!occupied && attempt <= MAX_NUMBERED_NAMES) {
        assertCurrent()
        try {
          const entries = await readRuntimeDirectory(context, worktreePath)
          occupied = new Set(entries.map((entry) => entry.name))
        } catch {
          // Some hosts allow file creation but not directory listings.
          skipNumbered = true
        }
      } else {
        skipNumbered = true
      }
      continue
    }

    assertCurrent()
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
    if (!defer && !(await createUntitledFileOnDisk(context, filePath, content, assertCurrent)).ok) {
      continue
    }

    assertCurrent()
    return {
      filePath,
      relativePath: fileName,
      worktreeId,
      language: detectLanguage(fileName),
      isUntitled: true,
      deleteUntouchedOnClose: defer ? true : content === null ? undefined : false,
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
