import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import type { TerminalPasteExecutionResult, TerminalPasteRuntime } from './terminal-paste-model'
import { pasteTextIntoTerminalPane } from './terminal-pane-paste-dispatch'

type StartupCommandPane = Parameters<typeof pasteTextIntoTerminalPane>[0]['pane']

type ExecuteTerminalStartupCommandPasteArgs = {
  command: string
  pane: StartupCommandPane
  ptyId: string | null
  runtime: TerminalPasteRuntime
  transport: Pick<PtyTransport, 'sendInput'>
  isTargetCurrent?: (ptyId: string | null) => boolean
}

export async function executeTerminalStartupCommandPaste({
  command,
  pane,
  ptyId,
  runtime,
  transport,
  isTargetCurrent
}: ExecuteTerminalStartupCommandPasteArgs): Promise<TerminalPasteExecutionResult> {
  const isCurrent = (): boolean => isTargetCurrent?.(ptyId) ?? true
  return pasteTextIntoTerminalPane({
    pane,
    text: command,
    source: 'programmatic',
    ptyId,
    runtime,
    transport,
    inputKind: 'launch',
    isTargetCurrent: isCurrent,
    canContinue: isCurrent
  })
}
