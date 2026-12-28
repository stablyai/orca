import type { ILink, ILinkProvider, Terminal } from '@xterm/xterm'

import {
  focusRendererTerminalHandle,
  focusRuntimeTerminalHandle,
  provesTerminalGone
} from '@/lib/terminal/handles/focus-terminal-handle'
import { extractTerminalHandleLinks, TERMINAL_HANDLE_PREFIX } from './terminal-handle-extraction'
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

type TerminalHandleLinkProviderDeps = {
  getTerminal: () => Terminal | null
  getRuntimeEnvironmentId: () => string | null
  linkTooltip: HTMLElement
  getLinkActionContext?: () => TerminalLinkActionContext | null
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
              const showActions = deps.getLinkActionContext?.() !== null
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
      if (!focusRendererTerminalHandle(parsed.text, runtimeEnvironmentId)) {
        await focusRuntimeTerminalHandleOrLocal(parsed.text, runtimeEnvironmentId)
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

/** A handle printed on a paired host may name a terminal of this computer, whose PTY ids hold no handle. */
async function focusRuntimeTerminalHandleOrLocal(
  handle: string,
  runtimeEnvironmentId: string | null
): Promise<void> {
  try {
    await focusRuntimeTerminalHandle(handle, runtimeEnvironmentId)
  } catch (error) {
    if (!runtimeEnvironmentId?.trim() || !provesTerminalGone(error)) {
      throw error
    }
    await focusRuntimeTerminalHandle(handle, null)
  }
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
