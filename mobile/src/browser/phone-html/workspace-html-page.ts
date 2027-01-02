import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import { fileUriToFilesystemPath } from '#shared/file-links/file-uri-path'
import { isHtmlFilePath } from '#shared/file-links/html-file-url'

export type BrowserTabWorkspace = { path: string | null; hostId: string | null }

export type WorkspaceHtmlFile = { absolutePath: string; relativePath: string }

/** The workspace HTML file a browser tab shows; null when the phone can't be sure to read that same file. */
export function workspaceHtmlFileFromBrowserUrl(
  pageUrl: string,
  workspace: BrowserTabWorkspace | undefined
): WorkspaceHtmlFile | null {
  // An SSH workspace's tab opens file: on the computer, where the same path is another file.
  if (!workspace?.path || workspace.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  let url: URL
  try {
    url = new URL(pageUrl)
  } catch {
    return null
  }
  const absolutePath = /%2f|%5c/i.test(url.pathname) ? null : fileUriToFilesystemPath(url)
  if (!absolutePath || !isHtmlFilePath(absolutePath)) {
    return null
  }
  const relativePath = relativePathInsideRoot(workspace.path, absolutePath)
  return relativePath ? { absolutePath, relativePath } : null
}
