import type {
  HttpLinkActionDestinations as TerminalHttpLinkActionDestinations,
  HttpLinkRoutingPreferenceRequester as TerminalLinkRoutingPreferenceRequester
} from '@/lib/browser/navigation/http-link-destinations'
import { resolveFileLinkPath } from './files/terminal-file-link-target'
import { isWindowsAbsolutePathLike } from '../../../../../shared/file-access/cross-platform-path'
import { extractUncShareHost } from '../../../../../shared/file-access/unc-host'
import {
  isWindowsFileLinkHost,
  toWindowsHostDrivePath
} from '../../../../../shared/file-links/file-uri-path'
import type { LinkHandlerDeps } from './files/terminal-link-handlers'
import { classifyTerminalOscLinkTarget } from '../../../../../shared/terminal/links/terminal-osc-link-target'
import {
  isTerminalLinkDirectActivation,
  isTerminalOwnedLinkGesture
} from './gestures/terminal-link-activation'
import { handleTerminalHttpLink } from './http/terminal-url-link-hit-testing'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import type { TerminalLinkActionContext } from './terminal-link-action-request'
import { handleTerminalFileLink } from './files/terminal-file-link-actions'
import { showFileLinkOpenFailureToast } from '@/lib/files/open/file-link-open-failure-toast'
import {
  getTerminalFileContext,
  shouldOpenTerminalFileWithSystemDefault,
  terminalPathWslDistro
} from '../host-files/terminal-file-path-mapping'
import { getCachedLocalHostname } from './terminal-local-hostname'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'

type TerminalLinkEvent = Pick<MouseEvent, 'metaKey' | 'ctrlKey'> &
  Partial<
    Pick<
      MouseEvent,
      | 'altKey'
      | 'button'
      | 'clientX'
      | 'clientY'
      | 'shiftKey'
      | 'preventDefault'
      | 'stopPropagation'
    >
  >

type OscLinkDeps = Pick<LinkHandlerDeps, 'worktreeId' | 'worktreePath'> &
  Partial<
    Pick<
      LinkHandlerDeps,
      'runtimeEnvironmentId' | 'startupCwd' | 'terminalHomePath' | 'wslDistro' | 'sourceTabId'
    >
  > & {
    terminalHandle?: string | null
    sourceOwner?: HttpLinkSourceOwner
    requestOpenLinksInAppPreference?: TerminalLinkRoutingPreferenceRequester
    linkActionContext?: TerminalLinkActionContext | null
    actionDestinations?: TerminalHttpLinkActionDestinations
    /** The program on screen runs on the pane's host and puts that host's name in its file links. */
    fileLinksNamePaneHost?: boolean
  }

export function handleOscLink(
  rawText: string,
  event: TerminalLinkEvent | undefined,
  deps: OscLinkDeps
): boolean {
  // Desktop links require an intentional gesture; ordinary clicks/selecting must not open them. Mobile taps use WebView routing.
  if (!isTerminalOwnedLinkGesture(event)) {
    return false
  }
  const finish = (handled: boolean): boolean => {
    if (handled) {
      // Why: prevent anchor navigation without blocking xterm's document-level selection cleanup.
      event?.preventDefault?.()
    }
    return handled
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the link handlers read only the MouseEvent fields TerminalLinkEvent picks.
  const mouseEvent = event as MouseEvent
  const cwd = deps.startupCwd || deps.worktreePath
  // Why: stripped before classifying, so a bare `/E:/` drive root stays a non-link.
  const linkText = toWindowsHostDrivePath(rawText, cwd, deps.worktreePath)
  const isWindows = isWindowsUserAgent()
  const workspaceUncHost =
    isWindows && !deps.runtimeEnvironmentId ? extractUncShareHost(deps.worktreePath) : null
  const paneHostname = deps.fileLinksNamePaneHost
    ? paneHostnameFor(linkText, deps, isWindows)
    : null
  const target = classifyTerminalOscLinkTarget(linkText, {
    windowsPathsFirst: isWindowsFileLinkHost(cwd, deps.worktreePath),
    // Permit only the workspace's own non-WSL SMB host; WSL paths are always allowed.
    allowUncHost: false,
    allowedUncHost: workspaceUncHost,
    localHostname: paneHostname ?? localHostnameFor(deps, isWindows)
  })
  if (target?.kind === 'url') {
    return finish(
      handleTerminalHttpLink(target.url, mouseEvent, {
        worktreeId: deps.worktreeId,
        sourceTabId: deps.sourceTabId,
        sourceOwner:
          deps.sourceOwner ??
          (deps.runtimeEnvironmentId
            ? { kind: 'runtime', runtimeEnvironmentId: deps.runtimeEnvironmentId }
            : { kind: 'local' }),
        requestOpenLinksInAppPreference: deps.requestOpenLinksInAppPreference,
        linkActionContext: deps.linkActionContext,
        actionDestinations: deps.actionDestinations,
        actionDestination: rawText
      })
    )
  }
  if (target?.kind === 'external-app') {
    const open = window.api.shell.openExternalAppLink
    // Why direct only: another app opens on the modifier click, never on a plain or middle click.
    if (!open || !isTerminalLinkDirectActivation(event)) {
      return false
    }
    void open(target.url)
    return finish(true)
  }
  const file =
    target?.kind === 'file-url'
      ? {
          absolutePath: target.target.filePath,
          line: target.target.line,
          column: target.target.column
        }
      : target?.kind === 'path'
        ? resolveFileLinkPath(target.link, {
            ...deps,
            cwd,
            homePath: deps.terminalHomePath,
            homeOnHost: true
          })
        : null
  if (!file) {
    return false
  }
  const relativeLinkPath =
    target?.kind === 'path' &&
    !target.link.pathText.startsWith('/') &&
    !target.link.pathText.startsWith('\\') &&
    !target.link.pathText.startsWith('~') &&
    !isWindowsAbsolutePathLike(target.link.pathText)
      ? target.link.pathText
      : null
  return finish(
    handleTerminalFileLink(
      file.absolutePath,
      file.line,
      file.column,
      mouseEvent,
      {
        ...deps,
        ...(relativeLinkPath ? { relativeLinkPath, relativeLinkCwd: cwd } : {}),
        ...(paneHostname ? { hostFileOnly: true } : {}),
        onOpenFailure: (failure) => showFileLinkOpenFailureToast(file.absolutePath, failure)
      },
      deps.linkActionContext,
      rawText
    )
  )
}

/** True when a modifier click on this OSC link asks to open another app, so its hover hint says so. */
export function opensExternalApp(rawText: string): boolean {
  return (
    classifyTerminalOscLinkTarget(rawText, { windowsPathsFirst: false, allowUncHost: false })
      ?.kind === 'external-app' && window.api.shell.openExternalAppLink !== undefined
  )
}

// Why the link's own name: Codex keeps the hostname it started with, and SSH hosts name themselves.
function paneHostnameFor(uri: string, deps: OscLinkDeps, isWindows: boolean): string | null {
  const hostname = /^file:/i.test(uri) && URL.canParse(uri) ? new URL(uri).hostname : ''
  return hostname && !isNativeWindowsPane(deps, isWindows) ? hostname : null
}

// rg and GNU ls name this machine in file URLs; SSH and runtime hosts name themselves.
function localHostnameFor(deps: OscLinkDeps, isWindows: boolean): string | null {
  const hostname = getCachedLocalHostname()
  return hostname && isLocalFilePane(deps) && !isNativeWindowsPane(deps, isWindows)
    ? hostname
    : null
}

function isLocalFilePane(deps: OscLinkDeps): boolean {
  return shouldOpenTerminalFileWithSystemDefault(
    getTerminalFileContext(deps.worktreeId, deps.worktreePath, deps.runtimeEnvironmentId)
  )
}

// Why: native Windows reads file://<this PC>/share as its own SMB share, not a local root path.
function isNativeWindowsPane(deps: OscLinkDeps, isWindows: boolean): boolean {
  return (
    isWindows && !terminalPathWslDistro(deps.worktreePath, deps.wslDistro) && isLocalFilePane(deps)
  )
}
