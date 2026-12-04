import type { TerminalPathExistsCache } from './terminal-path-exists-cache'
import { createTerminalPathExistenceBatch } from './terminal-path-existence-batch'
import type { IDisposable, ILink, ILinkProvider, Terminal } from '@xterm/xterm'
import { extractTerminalFileLinkReadings } from '../../../../../../shared/terminal/links/terminal-links'
import { isWindowsFileLinkHost } from '../../../../../../shared/file-links/file-uri-path'
import { preferLongestNonOverlappingMatches } from '../../../../../../shared/text/longest-non-overlapping-matches'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { buildCandidateLogicalLinesForBufferPosition } from '../../../../../../shared/terminal/links/terminal-link-buffer-hit-testing'
import {
  openFilePathLinkAtBufferPosition,
  findVerifiedFilePathLinkAtBufferPosition
} from './terminal-file-link-hit-testing'
import './terminal-file-open-routing'
import { shouldOpenTerminalFileWithSystemDefault } from '../../host-files/terminal-file-path-mapping'
import { isHtmlFilePath, localHtmlFileDestinations } from './local-html-file-destinations'
import { fileLinkTargetExists, resolveFileLinkTarget } from './terminal-file-link-target'
import {
  rangeForParsedFileLink,
  type WrappedLogicalLine
} from '../../../../../../shared/terminal/links/wrapped-terminal-link-ranges'
import {
  getTerminalHtmlFileOpenHint,
  getTerminalOrcaFileOpenHint,
  getTerminalWorktreePathOpenHint,
  getTerminalFileOpenHint
} from '../terminal-link-open-hints'
import {
  isTerminalLinkDirectActivation,
  isTerminalLinkFloatingActivation
} from '../gestures/terminal-link-activation'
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
  /** Pass the activation event so floating chords remain available when plain and middle clicks are disabled. */
  getLinkActionContext?: (paneId: number, event?: MouseEvent) => TerminalLinkActionContext | null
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

/** Provide verified file links and retain their source host and pointer activation context. */
export function createFilePathLinkProvider(
  paneId: number,
  deps: LinkHandlerDeps,
  linkTooltip: HTMLElement,
  openLinkHint: string
): ILinkProvider {
  const { startupCwd, managerRef, pathExistsCache, worktreeId, worktreePath } = deps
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
        const { links, guesses } = extractTerminalFileLinkReadings(logicalLine.text, windowsHost)
        // Why guesses too: every reading below is shown only once the host finds its file.
        return [...links, ...guesses].flatMap((parsed) => {
          const range = rangeForParsedFileLink(logicalLine, parsed.startIndex, parsed.endIndex)
          return range && range.start.y <= bufferLineNumber && range.end.y >= bufferLineNumber
            ? [{ logicalLine, parsed, range }]
            : []
        })
      })
      if (rowLinks.length === 0) {
        callback(undefined)
        return
      }

      const pathExists = createTerminalPathExistenceBatch()
      // A rejected wrapped-path guess must not hide verified sibling paths.
      void Promise.allSettled(
        rowLinks.map(async ({ logicalLine, parsed, range }): Promise<ProvidedFileLink | null> => {
          const runtimeEnvironmentId =
            deps.getRuntimeEnvironmentIdForPane?.(paneId) ?? deps.runtimeEnvironmentId ?? null
          const target = resolveFileLinkTarget(parsed, {
            cwd,
            homePath: deps.terminalHomePath,
            worktreeId,
            worktreePath,
            runtimeEnvironmentId,
            wslDistro: deps.wslDistro,
            homeOnHost: true
          })
          if (!target) {
            return null
          }
          const terminalHandle = deps.getRuntimeTerminalHandleForPane?.(paneId) ?? null
          if (!(await fileLinkTargetExists(target, pathExistsCache, pathExists, terminalHandle))) {
            return null
          }
          const { absolutePath: mappedPath, fileContext } = target

          return {
            logicalLine,
            link: {
              range,
              text: parsed.displayText,
              activate: (event) => {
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
                      sourceTabId: deps.sourceTabId,
                      onOpenFailure: (failure) => showFileLinkOpenFailureToast(mappedPath, failure)
                    },
                    deps.getLinkActionContext?.(paneId, event)
                  )
                ) {
                  pane.terminal.clearSelection?.()
                }
              },
              hover: () => {
                // Only local paths can use the Shift+modifier OS escape hatch.
                const canOpenWithSystemDefault =
                  shouldOpenTerminalFileWithSystemDefault(fileContext)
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
          const links = preferLongestNonOverlappingLinks(providedLinks)
            .filter(({ logicalLine }) => latestFingerprints.has(logicalLine.fingerprint))
            .map(({ link }) => link)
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

/** Resolve a cached file hit using this pane’s current cwd and runtime owner before reserving its mouse input. */
export function verifiedFileLinkAtMouseEvent(
  paneId: number,
  terminal: Terminal,
  event: MouseEvent,
  deps: LinkHandlerDeps
) {
  const position = getTerminalBufferPositionForMouseEvent(terminal, event)
  return position
    ? findVerifiedFilePathLinkAtBufferPosition(terminal.buffer.active, position, terminal.cols, {
        ...deps,
        startupCwd: deps.getPaneLinkCwd?.(paneId) ?? deps.startupCwd,
        runtimeEnvironmentId:
          deps.getRuntimeEnvironmentIdForPane?.(paneId) ?? deps.runtimeEnvironmentId
      })
    : null
}

/** Activate verified file links when xterm has not handled the click, preserving drag and selection gestures. */
export function installFilePathLinkClickFallback(
  paneId: number,
  terminal: Terminal,
  deps: LinkHandlerDeps
): IDisposable {
  const mouseUpListenerOptions = { capture: true }
  const handleMouseUp = (event: MouseEvent): void => {
    if (isTerminalLinkFloatingActivation(event)) {
      const link = verifiedFileLinkAtMouseEvent(paneId, terminal, event, deps)
      if (
        link &&
        handleTerminalFileLink(
          link.absolutePath,
          link.line,
          link.column,
          event,
          {
            ...deps,
            runtimeEnvironmentId:
              deps.getRuntimeEnvironmentIdForPane?.(paneId) ?? deps.runtimeEnvironmentId,
            terminalHandle: deps.getRuntimeTerminalHandleForPane?.(paneId),
            onOpenFailure: (failure) => showFileLinkOpenFailureToast(link.absolutePath, failure)
          },
          deps.getLinkActionContext?.(paneId, event)
        )
      ) {
        terminal.clearSelection()
      }
      return
    }
    if (!isTerminalLinkDirectActivation(event)) {
      return
    }

    const position = getTerminalBufferPositionForMouseEvent(terminal, event)
    if (!position) {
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
