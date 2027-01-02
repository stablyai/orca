import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { deriveMarkdownPreviewSourceRoot } from '../../markdown-preview/links/markdown-preview-source-routing'
import { useDocumentImageRuntimeContext } from '../../markdown-preview/surface/use-document-image-runtime-context'

/** Markdown cell images resolve against the notebook like a .md preview's do, on the same host. */
export function useIpynbImageContext({
  fileId,
  filePath,
  worktreeId,
  rootPath
}: {
  fileId: string
  filePath: string
  worktreeId: string
  rootPath: string | null
}) {
  const openFile = useAppStoreKey('openFiles', (openFiles) =>
    openFiles.find((file) => file.id === fileId)
  )
  const { runtimeContext: documentRuntimeContext } = useDocumentImageRuntimeContext({
    filePath,
    worktreeId,
    // Why: a workspace that is not listed yet has no path; derive its root as the .md preview does.
    worktreeRoot:
      rootPath ??
      (worktreeId ? deriveMarkdownPreviewSourceRoot(filePath, openFile?.relativePath) : null),
    runtimeEnvironmentId: openFile?.runtimeEnvironmentId,
    externalSshTargetId: openFile?.externalSshTargetId
  })
  // Why: with no root, undefined would read a runtime-owned file's images off the client disk.
  // null reads nothing; https images and attachments bypass the owner check in the cell.
  const imageRuntimeContext =
    documentRuntimeContext === undefined && openFile?.runtimeEnvironmentId?.trim()
      ? null
      : documentRuntimeContext
  const sourceRuntimeEnvironmentId = openFile?.runtimeEnvironmentId ?? null
  return useMemo(
    () => ({
      imageContext: { filePath, runtimeContext: imageRuntimeContext },
      sourceRuntimeEnvironmentId
    }),
    [filePath, imageRuntimeContext, sourceRuntimeEnvironmentId]
  )
}
