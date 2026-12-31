import {
  isCaseInsensitiveRuntimeRoot,
  isWindowsAbsolutePathLike,
  relativePathInsideRoot
} from '../../../../../../shared/file-access/cross-platform-path'
import {
  fileUriToFilesystemPath,
  filesystemPathToFileUri,
  resolveHrefFromFilesystemPath
} from '../../../../../../shared/file-links/file-uri-path'
import { projectMarkdownHrefForClipboard } from '@/lib/editor/markdown/markdown-internal-links'

export function isRelativeClipboardLink(href: string): boolean {
  const projected = projectMarkdownHrefForClipboard(href)
  return Boolean(projected && !/^(?:[a-z][a-z\d+.-]*:|[/\\#?])/i.test(projected))
}

export function resolveRelativeClipboardLink(href: string, filePath: string): string | null {
  if (!isRelativeClipboardLink(href)) {
    return null
  }
  try {
    // Why: moving a link must keep its text, so a `#` here is never reinterpreted as part of the path.
    const target = resolveHrefFromFilesystemPath(href, filePath)
    return target.protocol === 'file:' && fileUriToFilesystemPath(target) !== null
      ? target.toString()
      : null
  } catch {
    return null
  }
}

/** Rewrites a relative href so it keeps its target from another note in the same workspace root;
 * returns the original href whenever the target or destination lies outside that root. */
export function rebaseClipboardLink(
  href: string,
  absoluteHref: string,
  destinationFilePath: string,
  workspaceRoot: string
): string {
  if (resolveRelativeClipboardLink(href, destinationFilePath) === absoluteHref) {
    return href
  }
  const target = new URL(absoluteHref)
  const targetPath = fileUriToFilesystemPath(target)
  const destinationInRoot = relativePathInsideRoot(workspaceRoot, destinationFilePath)
  if (
    targetPath === null ||
    relativePathInsideRoot(workspaceRoot, targetPath) === null ||
    !destinationInRoot
  ) {
    return href
  }
  const canonicalTarget = new URL(filesystemPathToFileUri(targetPath))
  canonicalTarget.search = target.search
  canonicalTarget.hash = target.hash
  const destination = new URL(filesystemPathToFileUri(destinationFilePath))
  const windows = isWindowsAbsolutePathLike(targetPath)
  const caseInsensitive = isCaseInsensitiveRuntimeRoot(targetPath)
  const targetSegments = canonicalTarget.pathname.split('/')
  const directorySegments = destination.pathname.split('/').slice(0, -1)
  const equal = (left: string, right: string): boolean =>
    caseInsensitive ? left.toLowerCase() === right.toLowerCase() : left === right
  if (
    canonicalTarget.host !== destination.host ||
    windows !== isWindowsAbsolutePathLike(destinationFilePath)
  ) {
    return href
  }
  let common = 0
  while (
    common < targetSegments.length &&
    common < directorySegments.length &&
    equal(targetSegments[common], directorySegments[common])
  ) {
    common++
  }
  const parentSteps = directorySegments.length - common
  // Why: never climb past the workspace root even if root spellings differ (NFC, case, aliases).
  if (parentSteps > destinationInRoot.split('/').length - 1) {
    return href
  }
  const relative = [...Array<string>(parentSteps).fill('..'), ...targetSegments.slice(common)].join(
    '/'
  )
  return `${relative || './'}${canonicalTarget.search}${canonicalTarget.hash}`
}
