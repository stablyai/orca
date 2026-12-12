import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  httpLinkDirectClickDestination,
  type HttpLinkDestination
} from '@/lib/browser/navigation/http-link-destinations'
import { isHtmlFilePath, localHtmlFileDestinations } from './local-html-file-destinations'
import type { FileOpenFailure } from './terminal-file-open-failure'

type SystemFileOpenArgs = {
  filePath: string
  systemOpenOwnerHostId: ExecutionHostId | null
  canOpenLocalClientFile: boolean
  clientLocal: boolean
  hasHostGrant: boolean
  isDirectory: boolean
  explicitGroupRequest: boolean
  explicitEditor: boolean
  explicitBrowser: boolean
  openWithSystemDefault: boolean
  browserDestination?: HttpLinkDestination
  line: number | null
  column: number | null
  isCurrentRequest: () => boolean
  onFailure?: (failure: FileOpenFailure) => void
}

/**
 * Routes a non-directory file to the OS default app when requested or when local HTML
 * link routing selects the system browser. Returns true when handled (launched or reported
 * as failed); false when routing should continue to Orca's browser or editor.
 */
export async function tryOpenDetectedFileWithSystemDefault(
  args: SystemFileOpenArgs
): Promise<boolean> {
  // Remote hints promise Orca before resolution; explicit group requests must reach HTML branch to be refused.
  const pageDestination =
    args.canOpenLocalClientFile &&
    !args.clientLocal &&
    !args.hasHostGrant &&
    !args.explicitGroupRequest &&
    !args.explicitEditor &&
    isHtmlFilePath(args.filePath)
      ? args.explicitBrowser
        ? 'orca'
        : (args.browserDestination ??
          httpLinkDirectClickDestination(localHtmlFileDestinations(), args.openWithSystemDefault))
      : null
  const opensWithSystemDefault = pageDestination
    ? pageDestination === 'system'
    : args.openWithSystemDefault
  // Why folders skip this: the folder branch opens them with the OS too, and reports a failed open.
  if (!opensWithSystemDefault || args.systemOpenOwnerHostId === null || args.isDirectory) {
    return false
  }
  const location =
    args.line === null ? undefined : { line: args.line, column: args.column ?? undefined }
  let opened = false
  let openError: unknown
  try {
    opened = await window.api.shell.openFilePath(
      args.filePath,
      args.systemOpenOwnerHostId,
      location
    )
  } catch (error) {
    opened = false
    openError = error
  }
  if (opened) {
    return true
  }
  if (pageDestination !== null) {
    return false
  }
  if (args.isCurrentRequest()) {
    args.onFailure?.({ verdict: 'unavailable', error: openError })
  }
  return true
}
