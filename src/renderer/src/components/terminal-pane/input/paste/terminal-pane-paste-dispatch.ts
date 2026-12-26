import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { resolveProtectedMultilinePasteOptionsForPane } from './terminal-agent-paste-bracketing'
import { resolveTerminalInputHostPlatform } from '../terminal-input-host-platform'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { pasteTerminalText } from './terminal-bracketed-paste'
import { executeTerminalPastePlan } from './terminal-paste-executor'
import { planTerminalPasteWithYield } from './terminal-paste-coordinator'
import type {
  TerminalPasteExecutionResult,
  TerminalPasteRuntime,
  TerminalPasteSource,
  TerminalPasteTextOptions
} from './terminal-paste-model'
import {
  writeTerminalPastePtyInput,
  writeTerminalPastePtyInputBatch
} from './terminal-pty-paste-writer'

export function protectedPanePasteOptions(args: {
  platform: NodeJS.Platform
  isWindowsClient: boolean
  worktreeId: string
  tabId: string
  leafId: string
  transport: PtyTransport | undefined
}): TerminalPasteTextOptions | undefined {
  const state = useAppStore.getState()
  return resolveProtectedMultilinePasteOptionsForPane({
    isWindowsClient: args.isWindowsClient,
    hostPlatform: resolveTerminalInputHostPlatform({
      clientPlatform: args.platform,
      state,
      statuses: readRuntimeStatuses(),
      worktreeId: args.worktreeId,
      transport: args.transport ?? null
    }),
    agentStatusByPaneKey: state.agentStatusByPaneKey,
    paneForegroundAgentByPaneKey: state.paneForegroundAgentByPaneKey,
    tabId: args.tabId,
    leafId: args.leafId
  })
}

type PasteTextIntoTerminalPaneArgs = {
  pane: { id: number; leafId: string; terminal: Parameters<typeof pasteTerminalText>[0] }
  text: string
  source: TerminalPasteSource
  ptyId: string | null
  runtime: TerminalPasteRuntime
  transport:
    | Pick<
        PtyTransport,
        | 'sendInput'
        | 'sendInputAccepted'
        | 'sendInputBatchAccepted'
        | 'isHoldingInput'
        | 'earlyPaste'
      >
    | undefined
  inputKind: 'driving' | 'launch'
  isTargetCurrent: () => boolean
  canContinue: () => boolean
  planOptions?: Pick<
    TerminalPasteTextOptions,
    'forceBracketedPaste' | 'forceBracketedPasteForMultiline' | 'windowsInputRecordNewline'
  >
}

export async function pasteTextIntoTerminalPane({
  pane,
  text,
  source,
  ptyId,
  runtime,
  transport,
  inputKind,
  isTargetCurrent,
  canContinue,
  planOptions
}: PasteTextIntoTerminalPaneArgs): Promise<TerminalPasteExecutionResult> {
  const early = inputKind === 'driving' ? transport?.earlyPaste : undefined
  const held = early?.hold(text, {
    opens: source !== 'programmatic',
    forceMarkers:
      planOptions?.forceBracketedPaste === true ||
      (planOptions?.forceBracketedPasteForMultiline === true && /[\r\n]/.test(text))
  })
  if (held !== undefined) {
    return {
      ...(held
        ? { status: 'pasted' as const }
        : { status: 'rejected' as const, reason: 'pty-writer-unavailable' as const }),
      chunksWritten: 0,
      diagnostic: `early paste: ${held ? 'held' : 'full'}`,
      durationMs: 0
    }
  }
  const plan = await planTerminalPasteWithYield({
    text,
    source,
    target: { kind: 'terminal', paneId: pane.id, leafId: pane.leafId, ptyId, runtime },
    forceBracketedPaste: planOptions?.forceBracketedPaste,
    forceBracketedPasteForMultiline: planOptions?.forceBracketedPasteForMultiline,
    windowsInputRecordNewline: planOptions?.windowsInputRecordNewline,
    terminalBracketedPasteMode: pane.terminal.modes?.bracketedPasteMode === true
  })
  // Why: a held terminal takes a paste only as one entry, like a typed key; chunks need a bound, live PTY.
  const isHolding = (): boolean => transport?.isHoldingInput?.() === true
  return executeTerminalPastePlan(plan, {
    pasteText: (pasteText, pasteOptions) =>
      pasteTerminalText(pane.terminal, pasteText, pasteOptions),
    writePty:
      ptyId !== null && !isHolding()
        ? (data, signal) => writeTerminalPastePtyInput(transport, data, inputKind, signal)
        : undefined,
    writePtyBatch:
      ptyId !== null && !isHolding() && transport?.sendInputBatchAccepted
        ? (chunks, signal) => writeTerminalPastePtyInputBatch(transport, chunks, inputKind, signal)
        : undefined,
    isTargetCurrent,
    canContinue,
    isHoldingInput: isHolding
  })
}
