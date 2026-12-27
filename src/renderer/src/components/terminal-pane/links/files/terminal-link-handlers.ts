import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { FileLinkTarget } from './terminal-file-link-target'
import type { ReplyFileLinkReader } from './terminal-reply-file-links'
import type { TerminalPathExistsCache } from './terminal-path-exists-cache'
import { createTerminalPathExistenceBatch } from './terminal-path-existence-batch'
import type { IDisposable, ILink, ILinkProvider, Terminal } from '@xterm/xterm'
import { isWindowsFileLinkHost } from '../../../../../../shared/file-links/file-uri-path'
import { preferLongestNonOverlappingMatches } from '../../../../../../shared/text/longest-non-overlapping-matches'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import {
  buildCandidateLogicalLinesForBufferPosition,
  extractLogicalLineFileLinkReadings
} from '../../../../../../shared/terminal/links/terminal-link-buffer-hit-testing'
import { openFilePathLinkAtBufferPosition } from './terminal-file-link-hit-testing'
import { shouldOpenTerminalFileWithSystemDefault } from '../../host-files/terminal-file-path-mapping'
import {
  isHtmlFilePath,
  localHtmlFileDestinations
} from '@/lib/files/open/local-html-file-destinations'
import {
  fileLinkTargetExists,
  mayCheckFileLinkTargetUnprompted,
  resolveFileLinkTarget
} from './terminal-file-link-target'
import { probeRepoRootFileLinkHost } from './terminal-file-link-repo-root'
import { rangeForParsedLinkFromRow } from '#shared/terminal/links/terminal-link-row-range'
import type { WrappedLogicalLine } from '../../../../../../shared/terminal/links/wrapped-terminal-link-ranges'
import {
  getTerminalHtmlFileOpenHint,
  getTerminalOrcaFileOpenHint,
  getTerminalWorktreePathOpenHint,
  getTerminalFileOpenHint
} from '../terminal-link-open-hints'
import { isTerminalLinkDirectActivation } from '../gestures/terminal-link-activation'
import { getTerminalBufferPositionForMouseEvent } from '../../input/pointer/terminal-mouse-buffer-position'
import type { TerminalLinkActionContext } from '../terminal-link-action-request'
import { handleTerminalFileLink } from './terminal-file-link-actions'
import { showFileLinkOpenFailureToast } from '@/lib/files/open/file-link-open-failure-toast'

export type LinkHandlerDeps = {
  worktreeId: string
  worktreePath: string
  startupCwd: string
  getPaneLinkCwd?: (paneId: number) => string | null
  managerRef: React.RefObject<PaneManager | null>
  linkProviderDisposablesRef: React.RefObject<Map<number, IDisposable>>
  pathExistsCache: TerminalPathExistsCache
  runtimeEnvironmentId?: string | null
  terminalHomePath?: string | null
  wslDistro?: string | null
  getRuntimeEnvironmentIdForPane?: (paneId: number) => string | null
  /** The pane's terminal on its paired server, which may grant files it printed. */
  getRuntimeTerminalHandleForPane?: (paneId: number) => string | null
  getLinkActionContext?: (paneId: number) => TerminalLinkActionContext | null
  /** The terminal tab whose panes print these links; editor opens place beside its group. */
  sourceTabId?: string
}

type ProvidedFileLink = {
  link: ILink
  logicalLine: WrappedLogicalLine
}

function rangesOverlap(left: ILink['range'], right: ILink['range']): boolean {
  const leftStartsAfterRightEnds =
    left.start.y > right.end.y || (left.start.y === right.end.y && left.start.x > right.end.x)
  const rightStartsAfterLeftEnds =
    right.start.y > left.end.y || (right.start.y === left.end.y && right.start.x > left.end.x)
  return !leftStartsAfterRightEnds && !rightStartsAfterLeftEnds
}

function preferLongestNonOverlappingLinks(links: ProvidedFileLink[]): ProvidedFileLink[] {
  return preferLongestNonOverlappingMatches(links, {
    length: ({ link }) => link.text.length,
    overlaps: (left, right) => rangesOverlap(left.link.range, right.link.range),
    compareStart: (a, b) =>
      a.link.range.start.y - b.link.range.start.y || a.link.range.start.x - b.link.range.start.x
  })
}

export function paneFileLinkHost(deps: LinkHandlerDeps, paneId: number, cwd: string) {
  return {
    cwd,
    homePath: deps.terminalHomePath,
    homeOnHost: true,
    worktreeId: deps.worktreeId,
    worktreePath: deps.worktreePath,
    runtimeEnvironmentId:
      deps.getRuntimeEnvironmentIdForPane?.(paneId) ?? deps.runtimeEnvironmentId ?? null,
    wslDistro: deps.wslDistro
  }
}

export function fileLinkHandlers(
  pane: ManagedPane,
  deps: LinkHandlerDeps,
  target: FileLinkTarget,
  runtimeEnvironmentId: string | null,
  terminalHandle: string | null,
  openLinkHint: string,
  reply?: { isBufferValid: () => boolean }
): Pick<ILink, 'activate' | 'hover' | 'leave'> {
  const { worktreeId, worktreePath } = deps
  const { id: paneId, linkTooltip } = pane
  const { absolutePath: mappedPath, fileContext } = target
  return {
    activate: (event) => {
      if (reply && !reply.isBufferValid()) {
        return
      }
      if (
        handleTerminalFileLink(
          mappedPath,
          target.line,
          target.column,
          event,
          {
            worktreeId,
            worktreePath,
            runtimeEnvironmentId,
            wslDistro: deps.wslDistro,
            terminalHandle,
            hostFileOnly: Boolean(reply),
            sourceTabId: deps.sourceTabId,
            onOpenFailure: (failure) => showFileLinkOpenFailureToast(mappedPath, failure)
          },
          deps.getLinkActionContext?.(paneId)
        )
      ) {
        pane.terminal.clearSelection?.()
      }
    },
    hover: () => {
      // Only local paths can use the Shift+modifier OS escape hatch.
      const canOpenWithSystemDefault = shouldOpenTerminalFileWithSystemDefault(fileContext)
      const showActions = deps.getLinkActionContext
        ? deps.getLinkActionContext(paneId) !== null
        : true
      const hint = target.isKnownWorktreeRoot
        ? getTerminalWorktreePathOpenHint(canOpenWithSystemDefault, showActions)
        : canOpenWithSystemDefault
          ? isHtmlFilePath(mappedPath)
            ? getTerminalHtmlFileOpenHint(localHtmlFileDestinations(), showActions)
            : showActions
              ? openLinkHint
              : getTerminalFileOpenHint(false)
          : getTerminalOrcaFileOpenHint(showActions)
      linkTooltip.textContent = `${mappedPath} (${hint})`
      linkTooltip.style.display = ''
    },
    leave: () => {
      linkTooltip.style.display = 'none'
    }
  }
}

export function createFilePathLinkProvider(
  paneId: number,
  deps: LinkHandlerDeps,
  openLinkHint: string
): ILinkProvider {
  const { startupCwd, managerRef, pathExistsCache, worktreePath } = deps
  return {
    provideLinks: (bufferLineNumber, callback) => {
      const pane = managerRef.current?.getPanes().find((candidate) => candidate.id === paneId)
      if (!pane) {
        callback(undefined)
        return
      }

      const buffer = pane.terminal.buffer.active
      const cwd = deps.getPaneLinkCwd?.(paneId) ?? startupCwd
      const windowsHost = isWindowsFileLinkHost(cwd, worktreePath)
      // Why: xterm hit-tests only the hovered row, so checking the rest of a long line wastes host stats.
      const rowLinks = buildCandidateLogicalLinesForBufferPosition(
        buffer,
        bufferLineNumber
      ).flatMap((logicalLine) => {
        const { links, guesses, repoRootGuesses } = extractLogicalLineFileLinkReadings(
          logicalLine,
          windowsHost
        )
        // Why guesses too: every reading below is shown only once the host finds its file.
        return [
          ...[...links, ...guesses].map((parsed) => ({ parsed, fromRepoRoot: false })),
          ...repoRootGuesses.map((parsed) => ({ parsed, fromRepoRoot: true }))
        ].flatMap(({ parsed, fromRepoRoot }) => {
          const range = rangeForParsedLinkFromRow(logicalLine, parsed, bufferLineNumber)
          return range && range.start.y <= bufferLineNumber && range.end.y >= bufferLineNumber
            ? [{ logicalLine, parsed, range, fromRepoRoot }]
            : []
        })
      })
      if (rowLinks.length === 0) {
        callback(undefined)
        return
      }

      const pathExists = createTerminalPathExistenceBatch()
      const linkHost = paneFileLinkHost(deps, paneId, cwd)
      const terminalHandle = deps.getRuntimeTerminalHandleForPane?.(paneId) ?? null
      const repoRootHost = probeRepoRootFileLinkHost(
        linkHost,
        rowLinks.flatMap(({ parsed, fromRepoRoot }) => (fromRepoRoot ? [parsed] : [])),
        pathExistsCache,
        pathExists,
        terminalHandle
      )
      const checks = new Map<string, { fromTableCell: boolean; exists: Promise<boolean> }>()
      const targetExists = (target: FileLinkTarget, fromTableCell: boolean): Promise<boolean> => {
        const shared = checks.get(target.cacheKey)
        // Why: a table cell's batched answer is narrower than the check other readings need.
        if (shared && (fromTableCell || !shared.fromTableCell)) {
          return shared.exists
        }
        const exists = fileLinkTargetExists(target, pathExistsCache, pathExists, terminalHandle, {
          fromTableCell
        })
        checks.set(target.cacheKey, { fromTableCell, exists })
        return exists
      }
      // A rejected wrapped-path guess must not hide verified sibling paths.
      void Promise.allSettled(
        rowLinks.map(async ({ logicalLine, parsed, range, fromRepoRoot }) => {
          const knownHost = fromRepoRoot ? repoRootHost : linkHost
          // Why: awaiting a host the cache already knew would miss this turn's batched host request.
          const resolveHost = knownHost instanceof Promise ? await knownHost : knownHost
          const target = resolveHost && resolveFileLinkTarget(parsed, resolveHost)
          if (!target || !mayCheckFileLinkTargetUnprompted(target, linkHost)) {
            return null
          }
          if (!(await targetExists(target, logicalLine.rowScopedLinks === true))) {
            return null
          }
          return {
            logicalLine,
            link: {
              range,
              text: parsed.displayText,
              ...fileLinkHandlers(
                pane,
                deps,
                target,
                linkHost.runtimeEnvironmentId,
                terminalHandle,
                openLinkHint
              )
            }
          }
        })
      )
        .then((settledLinks) => {
          const latestFingerprints = new Set(
            buildCandidateLogicalLinesForBufferPosition(buffer, bufferLineNumber).map(
              (logicalLine) => logicalLine.fingerprint
            )
          )
          const providedLinks = settledLinks.flatMap((result) =>
            result.status === 'fulfilled' && result.value !== null ? [result.value] : []
          )
          // Why filter first: a stale reading must not displace a current one it overlaps.
          const links = preferLongestNonOverlappingLinks(
            providedLinks.filter(({ logicalLine }) =>
              latestFingerprints.has(logicalLine.fingerprint)
            )
          ).map(({ link }) => link)
          if (providedLinks.length > 0 && links.length === 0) {
            return
          }
          callback(links.length > 0 ? links : undefined)
        })
        .catch(() => {
          // Stale xterm callbacks must not escape best-effort discovery as unhandled rejections.
        })
    }
  }
}

export function installFilePathLinkClickFallback(
  paneId: number,
  terminal: Terminal,
  deps: LinkHandlerDeps,
  readReplyLinks: ReplyFileLinkReader
): IDisposable {
  const mouseUpListenerOptions = { capture: true }
  const handleMouseUp = (event: MouseEvent): void => {
    if (!isTerminalLinkDirectActivation(event)) {
      return
    }

    const position = getTerminalBufferPositionForMouseEvent(terminal, event)
    // A filename used as a label may name a different file than the Markdown destination.
    if (
      !position ||
      readReplyLinks(position.y).some(
        ({ range }) => position.x >= range.start.x && position.x <= range.end.x
      )
    ) {
      return
    }
    const runtimeEnvironmentId =
      deps.getRuntimeEnvironmentIdForPane?.(paneId) ?? deps.runtimeEnvironmentId ?? null
    // Retry hit testing on modifier mouseup: wrapped links can hover active without clickable-row activation. Opening coalesces duplicates.
    const opened = openFilePathLinkAtBufferPosition(
      terminal.buffer.active,
      position,
      terminal.cols,
      {
        startupCwd: deps.getPaneLinkCwd?.(paneId) ?? deps.startupCwd,
        terminalHomePath: deps.terminalHomePath,
        worktreeId: deps.worktreeId,
        worktreePath: deps.worktreePath,
        runtimeEnvironmentId,
        wslDistro: deps.wslDistro,
        terminalHandle: deps.getRuntimeTerminalHandleForPane?.(paneId) ?? null,
        pathExistsCache: deps.pathExistsCache,
        openWithSystemDefault: Boolean(event.shiftKey),
        sourceTabId: deps.sourceTabId,
        onOpenFailure: showFileLinkOpenFailureToast
      }
    )
    if (opened) {
      event.preventDefault()
      event.stopPropagation()
      terminal.clearSelection()
    }
  }

  const terminalElement = terminal.element
  terminalElement?.addEventListener('mouseup', handleMouseUp, mouseUpListenerOptions)
  return {
    dispose: () => {
      terminalElement?.removeEventListener('mouseup', handleMouseUp, mouseUpListenerOptions)
    }
  }
}
