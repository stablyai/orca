import type { ILink, ILinkProvider, Terminal } from '@xterm/xterm'

import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { revealWorkspaceSurface } from '@/lib/workspace/activation/workspace-surface-reveal'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { parseRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  buildWrappedLogicalLine,
  rangeForParsedFileLink
} from '../../../../../../shared/terminal/links/wrapped-terminal-link-ranges'
import {
  extractOrchestrationTaskLinks,
  focusRuntimeOrchestrationTask,
  ORCHESTRATION_TASK_PREFIX
} from './terminal-orchestration-task-links'
import {
  isTerminalLinkDirectActivation,
  isTerminalOwnedLinkGesture
} from '../gestures/terminal-link-activation'
import {
  requestTerminalLinkAction,
  type TerminalLinkActionContext
} from '../terminal-link-action-request'
import { translate } from '@/i18n/i18n'

export type ParsedTerminalHandleLink = {
  handle: string
  startIndex: number
  endIndex: number
}

export type TerminalHandleTarget = {
  worktreeId: string
  tabId: string
  leafId: string | null
  /** Runtime environment the target terminal runs in; null means local or SSH. */
  runtimeEnvironmentId: string | null
}

export type TerminalHandleFocusState = Pick<
  AppState,
  'tabsByWorktree' | 'ptyIdsByTabId' | 'terminalLayoutsByTabId'
>

type TerminalHandleLinkProviderDeps = {
  getTerminal: () => Terminal | null
  getRuntimeEnvironmentId: () => string | null
  linkTooltip: HTMLElement
  getLinkActionContext?: () => TerminalLinkActionContext | null
}

const TERMINAL_HANDLE_PREFIX = 'term_'
const MAX_TERMINAL_HANDLE_BODY_LENGTH = 128
const TERMINAL_HANDLE_BOUNDARY_CHAR = /[A-Za-z0-9_-]/

export function extractTerminalHandleLinks(lineText: string): ParsedTerminalHandleLink[] {
  return extractPrefixedTokenLinks(lineText, TERMINAL_HANDLE_PREFIX).map((link) => ({
    handle: link.token,
    startIndex: link.startIndex,
    endIndex: link.endIndex
  }))
}

function extractPrefixedTokenLinks(
  lineText: string,
  prefix: string
): { token: string; startIndex: number; endIndex: number }[] {
  if (!lineText.includes(prefix)) {
    return []
  }

  const links: { token: string; startIndex: number; endIndex: number }[] = []
  let searchStart = 0
  while (searchStart < lineText.length) {
    const startIndex = lineText.indexOf(prefix, searchStart)
    if (startIndex === -1) {
      break
    }

    const bodyStart = startIndex + prefix.length
    const tokenEnd = findPrefixedTokenEnd(lineText, bodyStart)
    searchStart = Math.max(tokenEnd, bodyStart + 1)
    const bodyLength = tokenEnd - bodyStart
    if (bodyLength === 0 || bodyLength > MAX_TERMINAL_HANDLE_BODY_LENGTH) {
      continue
    }

    const token = lineText.slice(startIndex, tokenEnd)
    if (
      TERMINAL_HANDLE_BOUNDARY_CHAR.test(lineText[startIndex - 1] ?? '') ||
      TERMINAL_HANDLE_BOUNDARY_CHAR.test(lineText[tokenEnd] ?? '')
    ) {
      continue
    }
    links.push({ token, startIndex, endIndex: tokenEnd })
  }
  return links
}

function findPrefixedTokenEnd(lineText: string, startIndex: number): number {
  let index = startIndex
  while (index < lineText.length && TERMINAL_HANDLE_BOUNDARY_CHAR.test(lineText[index])) {
    index += 1
  }
  return index
}

export function findTerminalHandleTarget(
  handle: string,
  state: TerminalHandleFocusState,
  runtimeEnvironmentId?: string | null
): TerminalHandleTarget | null {
  for (const [worktreeId, tabs] of Object.entries(state.tabsByWorktree)) {
    for (const tab of tabs) {
      const layout = state.terminalLayoutsByTabId[tab.id]
      for (const [leafId, ptyId] of Object.entries(layout?.ptyIdsByLeafId ?? {})) {
        const targetEnvironmentId = ptyEnvironmentIdForHandle(ptyId, handle, runtimeEnvironmentId)
        if (targetEnvironmentId !== undefined) {
          return { worktreeId, tabId: tab.id, leafId, runtimeEnvironmentId: targetEnvironmentId }
        }
      }

      const tabPtyIds = [tab.ptyId, ...(state.ptyIdsByTabId[tab.id] ?? [])].filter(
        (ptyId): ptyId is string => Boolean(ptyId)
      )
      for (const ptyId of tabPtyIds) {
        const targetEnvironmentId = ptyEnvironmentIdForHandle(ptyId, handle, runtimeEnvironmentId)
        if (targetEnvironmentId !== undefined) {
          return {
            worktreeId,
            tabId: tab.id,
            leafId: layout?.activeLeafId ?? null,
            runtimeEnvironmentId: targetEnvironmentId
          }
        }
      }
    }
  }
  return null
}

export function focusRendererTerminalHandle(
  handle: string,
  runtimeEnvironmentId?: string | null
): boolean {
  const store = useAppStore.getState()
  return focusFoundTerminalHandle(store, handle, runtimeEnvironmentId)
}

type TerminalHandleHostSelection = Pick<
  AppState,
  'setActiveWorktree' | 'setActiveTabType' | 'setActiveTab'
>

/** Apply a resolved target to the store; split from the lookup so the host switch is testable. */
export function focusFoundTerminalHandle(
  store: AppState & TerminalHandleHostSelection,
  handle: string,
  runtimeEnvironmentId?: string | null
): boolean {
  const target = findTerminalHandleTarget(handle, store, runtimeEnvironmentId)
  if (!target) {
    return false
  }

  // The target may live on another paired environment than the pane that printed the link, so
  // select (and stamp the visit for) the environment that owns the terminal, not the source pane's.
  revealWorkspaceSurface(
    store,
    target.worktreeId,
    undefined,
    executionHostIdForRuntimeEnvironment(target.runtimeEnvironmentId)
  )
  store.setActiveTabType('terminal', target.worktreeId)
  if (target.leafId) {
    activateTabAndFocusPane(target.tabId, target.leafId)
  } else {
    store.setActiveTab(target.tabId)
    focusTerminalTabSurface(target.tabId)
  }
  return true
}

function executionHostIdForRuntimeEnvironment(
  runtimeEnvironmentId: string | null
): ExecutionHostId {
  const environmentId = runtimeEnvironmentId?.trim()
  if (environmentId) {
    return toRuntimeExecutionHostId(environmentId)
  }
  // A web client's bare local terminal belongs to its server, not this browser.
  const pairedEnvironmentId = getPairedWebClientEnvironmentId(useAppStore.getState())
  return pairedEnvironmentId
    ? toRuntimeExecutionHostId(pairedEnvironmentId)
    : LOCAL_EXECUTION_HOST_ID
}

export function createTerminalHandleLinkProvider(
  deps: TerminalHandleLinkProviderDeps
): ILinkProvider {
  return {
    provideLinks: (bufferLineNumber, callback) => {
      const terminal = deps.getTerminal()
      if (!terminal) {
        callback(undefined)
        return
      }
      const logicalLine = buildWrappedLogicalLine(terminal.buffer.active, bufferLineNumber)
      if (
        !logicalLine ||
        (!logicalLine.text.includes(TERMINAL_HANDLE_PREFIX) &&
          !logicalLine.text.includes(ORCHESTRATION_TASK_PREFIX))
      ) {
        callback(undefined)
        return
      }

      const terminalLinks = extractTerminalHandleLinks(logicalLine.text).map((parsed) => ({
        kind: 'terminal' as const,
        text: parsed.handle,
        startIndex: parsed.startIndex,
        endIndex: parsed.endIndex
      }))
      const taskLinks = extractOrchestrationTaskLinks(logicalLine.text).map((parsed) => ({
        kind: 'task' as const,
        text: parsed.taskId,
        startIndex: parsed.startIndex,
        endIndex: parsed.endIndex
      }))
      const links = [...terminalLinks, ...taskLinks]
        .sort((a, b) => a.startIndex - b.startIndex)
        .map((parsed): ILink | null => {
          const range = rangeForParsedFileLink(logicalLine, parsed.startIndex, parsed.endIndex)
          if (!range) {
            return null
          }
          return {
            range,
            text: parsed.text,
            activate: (event) => {
              if (!isTerminalOwnedLinkGesture(event)) {
                return
              }
              let handled = false
              if (isTerminalLinkDirectActivation(event)) {
                event?.preventDefault()
                void activateParsedLink(parsed, deps.getRuntimeEnvironmentId())
                handled = true
              } else {
                handled = requestTerminalLinkAction(event, deps.getLinkActionContext?.(), {
                  destination: parsed.text,
                  kind: parsed.kind,
                  primary: {
                    label:
                      parsed.kind === 'terminal'
                        ? translate(
                            'auto.components.terminal.pane.TerminalLinkActionPopover.switchTerminal',
                            'Switch terminal'
                          )
                        : translate(
                            'auto.components.terminal.pane.TerminalLinkActionPopover.openTaskTerminal',
                            'Open task terminal'
                          ),
                    run: () => activateParsedLink(parsed, deps.getRuntimeEnvironmentId())
                  }
                })
              }
              if (handled) {
                terminal.clearSelection()
              }
            },
            hover: () => {
              const showActions = deps.getLinkActionContext
                ? deps.getLinkActionContext() !== null
                : true
              deps.linkTooltip.textContent = `${parsed.text} (${getTerminalHandleFocusHint(showActions)})`
              deps.linkTooltip.style.display = ''
            },
            leave: () => {
              deps.linkTooltip.style.display = 'none'
            }
          }
        })
        .filter((link): link is ILink => link !== null)

      callback(links.length > 0 ? links : undefined)
    }
  }
}

async function activateParsedLink(
  parsed: { kind: 'terminal' | 'task'; text: string },
  runtimeEnvironmentId: string | null
): Promise<void> {
  try {
    if (parsed.kind === 'terminal') {
      // A handle printed in one pane may belong to a terminal on any environment this window shows.
      if (
        !focusRendererTerminalHandle(parsed.text) &&
        !focusRendererTerminalHandle(parsed.text, runtimeEnvironmentId)
      ) {
        await focusRuntimeTerminalHandle(parsed.text, runtimeEnvironmentId)
      }
      return
    }
    // Retries change dispatches; runtime DB owns the latest terminal for a stable task ID.
    await focusRuntimeOrchestrationTask(parsed.text, runtimeEnvironmentId, (handle) =>
      focusRendererTerminalHandle(handle, runtimeEnvironmentId)
    )
  } catch (error: unknown) {
    console.warn('[terminal-handle-link] focus failed:', error)
  }
}

/**
 * The runtime environment a matching PTY runs in (null = local/SSH), or `undefined` when this PTY
 * does not carry the handle. A remote PTY names its own environment; a bare local handle belongs to
 * the local pane's environment, which is null unless the caller omits the environment entirely.
 */
function ptyEnvironmentIdForHandle(
  ptyId: string,
  handle: string,
  runtimeEnvironmentId?: string | null
): string | null | undefined {
  const targetEnvironmentId = runtimeEnvironmentId?.trim() || null
  if (ptyId === handle) {
    // A bare PTY id is local; it only matches a local pane (or a caller that omits the environment).
    return targetEnvironmentId === null ? null : undefined
  }
  const remotePty = parseRemoteRuntimePtyId(ptyId)
  if (!remotePty || remotePty.handle !== handle) {
    return undefined
  }
  const ptyEnvironmentId = remotePty.environmentId?.trim() || null
  if (runtimeEnvironmentId === undefined) {
    // A legacy owner-less `remote:` id names no environment; never read that as the local host.
    return ptyEnvironmentId ?? undefined
  }
  return ptyEnvironmentId === targetEnvironmentId ? ptyEnvironmentId : undefined
}

function getTerminalHandleFocusHint(showActions: boolean): string {
  if (navigator.userAgent.includes('Mac')) {
    return showActions
      ? translate(
          'auto.components.terminal.pane.linkOpenHints.handleMacActions',
          'Click for actions or ⌘+click to switch terminal'
        )
      : translate(
          'auto.components.terminal.pane.linkOpenHints.handleMac',
          '⌘+click to switch terminal'
        )
  }
  return showActions
    ? translate(
        'auto.components.terminal.pane.linkOpenHints.handleOtherActions',
        'Click for actions or Ctrl+click to switch terminal'
      )
    : translate(
        'auto.components.terminal.pane.linkOpenHints.handleOther',
        'Ctrl+click to switch terminal'
      )
}

export async function focusRuntimeTerminalHandle(
  handle: string,
  runtimeEnvironmentId: string | null
): Promise<void> {
  const environmentId = runtimeEnvironmentId?.trim()
  const target = environmentId
    ? ({ kind: 'environment', environmentId } as const)
    : ({ kind: 'local' } as const)
  // Main owns term_* mapping; resolve through terminal.focus on click instead of mirroring hover state.
  await callRuntimeRpc(target, 'terminal.focus', { terminal: handle, navigation: 'host' })
}
