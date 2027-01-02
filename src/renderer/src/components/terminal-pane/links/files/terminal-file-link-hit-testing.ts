import { readTerminalPathExistence } from './terminal-path-exists-cache'
import type { TerminalPathExistsCache } from './terminal-path-exists-cache'
import {
  findTerminalFileLinksAtBufferPosition,
  findSoftWrappedTerminalHttpLinkAtBufferPosition,
  isDirectTerminalFileLinkGuess
} from '#shared/terminal/links/terminal-link-buffer-hit-testing'
import { terminalLogicalLinkHasOscLink } from '#shared/terminal/links/terminal-osc-link-cells'
import { findTableCellFileLinksOnRow } from './terminal-table-cell-file-links'
import { openDetectedFilePath } from './terminal-file-open-routing'
import { getTerminalFileContext } from '../../host-files/terminal-file-path-mapping'
import type { TerminalFileContext } from '../../host-files/terminal-file-path-mapping'
import { beginLinkOpenRequest as reserveDetectedFilePathOpenTurn } from '@/lib/links/link-open-request'
import {
  fileLinkTargetExists,
  mayCheckFileLinkTargetUnprompted,
  resolveFileLinkTarget
} from './terminal-file-link-target'
import { isRepoRootFileLinkHostKnown, repoRootFileLinkHost } from './terminal-file-link-repo-root'
import type { FileLinkHost, FileLinkTarget } from './terminal-file-link-target'
import { createTerminalPathExistenceBatch } from './terminal-path-existence-batch'
import { isWindowsFileLinkHost } from '#shared/file-links/file-uri-path'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { FileOpenFailure } from '@/lib/files/open/terminal-file-open-failure'
import type { IBufferLine } from '@xterm/xterm'

type FileLinkHitTestDeps = {
  startupCwd: string
  terminalHomePath?: string | null
  worktreeId: string
  worktreePath: string
  runtimeEnvironmentId?: string | null
  wslDistro?: string | null
  terminalHandle?: string | null
  pathExistsCache?: TerminalPathExistsCache
  openWithSystemDefault?: boolean
  sourceTabId?: string | null
  /** Tells the user why a click opened nothing; skipped once a later click supersedes it. */
  onOpenFailure?: (absolutePath: string, failure: FileOpenFailure) => void
}

type ClickedFileLink = FileLinkTarget & {
  pathText: string
  displayText: string
  cachedExists: boolean | undefined
  hasOscLink: boolean
  /** Opens only once the host has found its file. */
  guess: boolean
  fromRepoRoot: boolean
}

// Why: a slow probe from an earlier click must not open its file after a later click.
let latestClickGesture = 0

export function openFilePathLinkAtBufferPosition(
  buffer: { getLine(y: number): IBufferLine | undefined },
  position: { x: number; y: number },
  terminalColumns: number,
  deps: FileLinkHitTestDeps
): boolean {
  const gesture = ++latestClickGesture
  const host: FileLinkHost = {
    ...deps,
    cwd: deps.startupCwd,
    homePath: deps.terminalHomePath,
    homeOnHost: true
  }
  const windowsHost = isWindowsFileLinkHost(deps.startupCwd, deps.worktreePath)
  const readings = findTerminalFileLinksAtBufferPosition(
    buffer,
    position,
    terminalColumns,
    windowsHost
  )
  // Why: a URL's own fragments parse as paths, but a ',' or ';' path glued on (CSV) stays a file, as before.
  if (
    !readings.links.some((link) => /[,;]/.test(link.logicalLine.text[link.startIndex - 1] ?? '')) &&
    findSoftWrappedTerminalHttpLinkAtBufferPosition(buffer, position, terminalColumns)
  ) {
    return false
  }
  // Why the cache: hovering the row asked which folders hold `.git`; a click cannot wait for it.
  const repoRootHost =
    readings.repoRootGuesses.length > 0 ? repoRootFileLinkHost(host, deps.pathExistsCache) : null
  // Why known only: before the hover's answer, a nested repository still reads as the workspace root.
  const prefersRepoRoot =
    repoRootHost !== null && isRepoRootFileLinkHostKnown(host, deps.pathExistsCache)
  const tableCellLinks = findTableCellFileLinksOnRow(buffer, position.y, windowsHost)
    .filter(({ range }) => position.x >= range.start.x && position.x <= range.end.x)
    .map(({ parsed, logicalLine }) => ({ ...parsed, logicalLine }))
  const links: ClickedFileLink[] = []
  for (const [parsed, guess, resolveHost] of [
    ...readings.links.map((link) => [link, false, host] as const),
    ...[...readings.guesses, ...tableCellLinks].map((link) => [link, true, host] as const),
    ...(repoRootHost
      ? readings.repoRootGuesses.map((link) => [link, true, repoRootHost] as const)
      : [])
  ]) {
    const target = resolveFileLinkTarget(parsed, resolveHost)
    const cachedExists =
      target && deps.pathExistsCache
        ? readTerminalPathExistence(deps.pathExistsCache, target.cacheKey)
        : undefined
    // Why: a guess the host may not be asked about (an external share) can never be confirmed.
    if (
      !target ||
      (guess && cachedExists !== true && !mayCheckFileLinkTargetUnprompted(target, host))
    ) {
      continue
    }
    // Why: hovering checks these joins; one it has not confirmed must not change what a click does.
    if (
      tableCellLinks.some((link) => link === parsed) &&
      cachedExists !== true &&
      !target.isKnownWorktreeRoot
    ) {
      continue
    }
    links.push({
      ...target,
      pathText: parsed.pathText,
      displayText: parsed.displayText,
      cachedExists,
      guess,
      fromRepoRoot: prefersRepoRoot && resolveHost === repoRootHost,
      hasOscLink: terminalLogicalLinkHasOscLink(
        buffer,
        parsed.logicalLine,
        parsed.startIndex,
        parsed.endIndex
      )
    })
  }

  // Why: only a written path, a confirmed guess, or an unspaced `$` / trailing-prose file URI guess without an OSC 8 link takes the click; prose beside a path stays ordinary text.
  if (
    !links.some(
      (link) =>
        !link.guess ||
        link.cachedExists === true ||
        (link.cachedExists !== false && !link.hasOscLink && isDirectTerminalFileLinkGuess(link))
    )
  ) {
    return false
  }
  // Why: a failure names the path the user sees, never a guess.
  const shown = shortestPath(links.filter((link) => !link.guess))
  const open = (link: ClickedFileLink, verified = link.cachedExists === true): void => {
    const { onOpenFailure } = deps
    // Why: a bare dotted word (`console.log`, `example.com`) is not a claim that a file exists.
    const reportsFailure =
      onOpenFailure && (verified || link.isKnownWorktreeRoot || /[\\/]/.test(link.pathText))
    const reportedPath =
      verified || link.isKnownWorktreeRoot || !shown ? link.absolutePath : shown.absolutePath
    openDetectedFilePath(link.absolutePath, link.line, link.column, {
      ...deps,
      openWithSystemDefault: deps.openWithSystemDefault === true,
      onOpenFailure: reportsFailure ? (failure) => onOpenFailure(reportedPath, failure) : undefined
    })
  }
  // Never stat external shares unprompted; open the path as written and let the host resolve it.
  const settled = (link: ClickedFileLink): boolean =>
    link.cachedExists === true ||
    link.isKnownWorktreeRoot ||
    (link.cachedExists === undefined && !mayCheckFileLinkTargetUnprompted(link, host))
  const unique = links.filter(
    (link, index) => links.findIndex((other) => other.cacheKey === link.cacheKey) === index
  )
  const best = longestPath(unique.filter(settled))
  // Why better only: a cached `foo.ts` must not win over an unchecked hard-wrapped `foo.ts.map` or repo-root `foo.ts`.
  const toProbe = unique.filter(
    (link) =>
      link.cachedExists === undefined && !settled(link) && (!best || isBetterReading(link, best))
  )
  // Why the visible path last: a click on a missing path still says so. An OSC 8 hyperlink there is xterm's to open.
  const visible = shown && !shown.hasOscLink && /[\\/]/.test(shown.pathText) ? shown : undefined
  if (toProbe.length === 0 || (!best && toProbe.length === 1 && !toProbe[0].guess)) {
    const link = best ?? toProbe[0] ?? visible
    if (link) {
      open(link)
    }
    return link !== undefined
  }

  // Probe before choosing a longer hard-wrap or spaced reading; otherwise a bad join can hide the real path.
  const isLatestOpen = reserveDetectedFilePathOpenTurn()
  const clickedHost = fileHostFingerprint(toProbe[0].fileContext)
  void probeClickedFileLinks(toProbe, deps).then((existing) => {
    // A changed host/pairing cannot authorize opening a same-named file on the new host.
    const currentHost = fileHostFingerprint(
      getTerminalFileContext(deps.worktreeId, deps.worktreePath, deps.runtimeEnvironmentId)
    )
    if (gesture !== latestClickGesture || !isLatestOpen() || currentHost !== clickedHost) {
      return
    }
    const found = longestPath(existing)
    // Without a verified reading, opening the shortest unchecked path reports the real failure.
    const link = found ?? best ?? shortestPath(toProbe.filter((link) => !link.guess)) ?? visible
    if (link) {
      open(link, link === found || link.cachedExists === true)
    }
  })
  return true
}

function fileHostFingerprint(context: TerminalFileContext): string {
  const environmentId = runtimeTargetEnvironmentId(context.target)
  return JSON.stringify([context, environmentId && getRuntimeEnvironmentRevision(environmentId)])
}

async function probeClickedFileLinks(
  links: ClickedFileLink[],
  deps: FileLinkHitTestDeps
): Promise<ClickedFileLink[]> {
  const pathExists = createTerminalPathExistenceBatch()
  const cache: TerminalPathExistsCache = deps.pathExistsCache ?? new Map()
  const exists = await Promise.all(
    links.map((link) =>
      // Why: a guess the host cannot answer must not hide a sibling.
      fileLinkTargetExists(link, cache, pathExists, deps.terminalHandle).catch(() => false)
    )
  )
  return links.filter((_, index) => exists[index])
}

function shortestPath(links: ClickedFileLink[]): ClickedFileLink | undefined {
  return links.reduce<ClickedFileLink | undefined>(
    (best, link) => (!best || link.pathText.length < best.pathText.length ? link : best),
    undefined
  )
}

/** The longer path; of two equal ones, git counted it from the repo root, not from the cwd. */
function isBetterReading(link: ClickedFileLink, other: ClickedFileLink): boolean {
  const longerBy = link.pathText.length - other.pathText.length
  return longerBy > 0 || (longerBy === 0 && link.fromRepoRoot && !other.fromRepoRoot)
}

function longestPath(links: ClickedFileLink[]): ClickedFileLink | undefined {
  return links.reduce<ClickedFileLink | undefined>(
    (best, link) => (!best || isBetterReading(link, best) ? link : best),
    undefined
  )
}
