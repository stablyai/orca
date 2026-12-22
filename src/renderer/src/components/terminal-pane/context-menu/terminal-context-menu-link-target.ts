import type { Terminal } from '@xterm/xterm'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import {
  openRoutedHttpLink,
  type HttpLinkRoutingPreferenceRequester
} from '@/lib/browser/navigation/http-link-destinations'
import { useAppStore } from '@/store/index'
import { openDetectedFilePath } from '../links/files/terminal-file-open-routing'
import {
  getLocalPathOpenOwnerForRoute,
  isRevealOrEditorOpenBlocked
} from '@/lib/files/os-open/local-path-open-guard'
import { revealInFileManager } from '@/lib/files/os-open/reveal-in-file-manager'
import { runTerminalCopy } from '../clipboard/terminal-copy-rejection-guards'
import {
  findTerminalFileLinksAtBufferPosition,
  findTerminalHttpLinkAtBufferPosition
} from '../../../../../shared/terminal/links/terminal-link-buffer-hit-testing'
import { getTerminalBufferPositionForMouseEvent } from '../input/pointer/terminal-mouse-buffer-position'
import {
  readTerminalPathExistence,
  type TerminalPathExistsCache
} from '../links/files/terminal-path-exists-cache'
import { resolveFileLinkTarget } from '../links/files/terminal-file-link-target'

export type TerminalContextMenuHttpLinkTarget = {
  kind: 'http'
  url: string
  sourceOwner: HttpLinkSourceOwner
}

export type TerminalContextMenuFileLinkTarget = {
  kind: 'file'
  absolutePath: string
  line: number | null
  column: number | null
  pathText: string
  sourceOwner: HttpLinkSourceOwner
  runtimeEnvironmentId: string | null
  wslDistro: string | null
}

export type TerminalContextMenuLinkTarget =
  | TerminalContextMenuHttpLinkTarget
  | TerminalContextMenuFileLinkTarget

export type ResolveTerminalContextMenuLinkTargetDeps = {
  startupCwd: string
  worktreeId: string
  worktreePath: string
  terminalHomePath?: string | null
  runtimeEnvironmentId?: string | null
  sourceOwner?: HttpLinkSourceOwner
  wslDistro?: string | null
  /** What the pane's hover links already checked; it decides between overlapping path readings. */
  pathExistsCache: TerminalPathExistsCache
}

type ResolvedFileMatch = {
  absolutePath: string
  line: number | null
  column: number | null
  pathText: string
  cachedExists: boolean | undefined
  isKnownWorktreeRoot: boolean
}

/**
 * Resolve the HTTP URL or file path under a context-menu mouse event (#9279).
 * HTTP wins over file when both match (e.g. path-looking query strings in URLs).
 */
export function resolveTerminalContextMenuLinkTarget(
  terminal: Terminal,
  event: Pick<MouseEvent, 'clientX' | 'clientY'>,
  deps: ResolveTerminalContextMenuLinkTargetDeps
): TerminalContextMenuLinkTarget | null {
  const position = getTerminalBufferPositionForMouseEvent(terminal, event as MouseEvent)
  if (!position) {
    return null
  }
  const buffer = terminal.buffer.active
  const httpUrl = findTerminalHttpLinkAtBufferPosition(buffer, position, terminal.cols)
  if (httpUrl) {
    return { kind: 'http', url: httpUrl, sourceOwner: deps.sourceOwner ?? { kind: 'local' } }
  }
  if (!deps.startupCwd) {
    return null
  }
  const file = findFilePathLinkAtBufferPosition(buffer, position, terminal.cols, deps)
  if (!file) {
    return null
  }
  return {
    kind: 'file',
    absolutePath: file.absolutePath,
    line: file.line,
    column: file.column,
    pathText: file.pathText,
    sourceOwner: deps.sourceOwner ?? { kind: 'local' },
    runtimeEnvironmentId: deps.runtimeEnvironmentId ?? null,
    wslDistro: deps.wslDistro ?? null
  }
}

function findFilePathLinkAtBufferPosition(
  buffer: Parameters<typeof findTerminalFileLinksAtBufferPosition>[0],
  position: { x: number; y: number },
  terminalColumns: number,
  deps: ResolveTerminalContextMenuLinkTargetDeps
): ResolvedFileMatch | null {
  const readings = findTerminalFileLinksAtBufferPosition(buffer, position, terminalColumns)
  const matches: ResolvedFileMatch[] = []
  for (const parsed of readings.links) {
    const target = resolveFileLinkTarget(parsed, {
      cwd: deps.startupCwd,
      homePath: deps.terminalHomePath,
      worktreeId: deps.worktreeId,
      worktreePath: deps.worktreePath,
      runtimeEnvironmentId: deps.runtimeEnvironmentId,
      wslDistro: deps.wslDistro
    })
    if (!target) {
      continue
    }
    matches.push({
      absolutePath: target.absolutePath,
      line: target.line,
      column: target.column,
      pathText: parsed.pathText,
      cachedExists: readTerminalPathExistence(deps.pathExistsCache, target.cacheKey),
      isKnownWorktreeRoot: target.isKnownWorktreeRoot
    })
  }
  const longest = (items: ResolvedFileMatch[]): ResolvedFileMatch | undefined =>
    [...items].sort((a, b) => b.pathText.length - a.pathText.length)[0]
  const match =
    longest(matches.filter((item) => item.cachedExists)) ??
    longest(matches.filter((item) => item.isKnownWorktreeRoot)) ??
    matches.find((item) => item.cachedExists !== false)
  return match ?? null
}

export function getTerminalContextMenuLinkCopyText(target: TerminalContextMenuLinkTarget): string {
  return target.kind === 'http' ? target.url : target.absolutePath
}

export function openTerminalContextMenuLinkTarget(
  target: TerminalContextMenuLinkTarget | null,
  deps: {
    worktreeId: string
    fallbackCwd: string
    requestOpenLinksInAppPreference?: HttpLinkRoutingPreferenceRequester
  }
): void {
  if (!target) {
    return
  }
  if (target.kind === 'http') {
    openRoutedHttpLink(target.url, {
      worktreeId: deps.worktreeId,
      sourceOwner: target.sourceOwner,
      requestOpenLinksInAppPreference: deps.requestOpenLinksInAppPreference
    })
    return
  }
  const worktree = useAppStore.getState().getKnownWorktreeById(deps.worktreeId)
  const worktreePath =
    worktree && 'path' in worktree && typeof worktree.path === 'string'
      ? worktree.path
      : deps.fallbackCwd
  openDetectedFilePath(target.absolutePath, target.line, target.column, {
    worktreeId: deps.worktreeId,
    worktreePath: worktreePath || deps.fallbackCwd,
    runtimeEnvironmentId: target.runtimeEnvironmentId,
    wslDistro: target.wslDistro
  })
}

export async function copyTerminalContextMenuLinkTarget(
  target: TerminalContextMenuLinkTarget,
  focus: () => void
): Promise<void> {
  await runTerminalCopy({
    selection: getTerminalContextMenuLinkCopyText(target),
    writeClipboardText: window.api.ui.writeClipboardText,
    // Why: a rejected clipboard write must not leave xterm unfocused after Radix closes the menu.
    focus
  })
}

function localPathOpenOwnerForSourceOwner(sourceOwner: HttpLinkSourceOwner) {
  switch (sourceOwner.kind) {
    case 'local':
      return getLocalPathOpenOwnerForRoute({})
    case 'runtime':
      return getLocalPathOpenOwnerForRoute({
        runtimeEnvironmentId: sourceOwner.runtimeEnvironmentId
      })
    case 'ssh':
      return getLocalPathOpenOwnerForRoute({ connectionId: sourceOwner.connectionId })
    case 'unknown':
      return 'unresolved' as const
  }
}

export function getTerminalContextMenuLinkRevealAction(
  target: TerminalContextMenuLinkTarget | null
): (() => void) | undefined {
  if (!target || target.kind !== 'file') {
    return undefined
  }
  const owner = localPathOpenOwnerForSourceOwner(target.sourceOwner)
  return isRevealOrEditorOpenBlocked(owner)
    ? undefined
    : () => void revealInFileManager(target.absolutePath, owner)
}
