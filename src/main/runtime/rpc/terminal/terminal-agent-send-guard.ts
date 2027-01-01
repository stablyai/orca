import type { z } from 'zod'
import type { TerminalSend } from '#shared/rpc-contract/terminal/terminal-unary-params'
import {
  UNFRAMED_AGENT_INPUT_MAX_BYTES,
  wrapTerminalBracketedPasteText
} from '#shared/terminal/input/terminal-bracketed-paste-text'
import { isTerminalInputTooLarge } from '#shared/terminal/input/terminal-input'
import { isSlashCommandDraft } from '#shared/native-chat/input/commands/native-chat-slash-commands'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { errorMessage } from '#shared/errors/error-message'
import {
  projectedComposerDraft,
  projectedPromptRow
} from '../../../daemon/emulation/terminal-screen-projection'
import { isStockPlaceholder } from '#shared/terminal/input/terminal-composer-stock-placeholder'
import { showsOpenCodexMenu } from '../../terminal/wait/codex-open-menu'

// Only mobile Chat sends plain text with a clear and Enter in one request.
export function mobileCodexChatPaste(
  runtime: OrcaRuntimeService,
  ptyId: string | null | undefined,
  params: z.infer<typeof TerminalSend>
): string | undefined {
  const { text } = params
  if (
    !params.clearInput ||
    !params.enter ||
    params.client?.type !== 'mobile' ||
    params.interrupt ||
    params.precedingWrites?.length ||
    params.requireInteractivePrompt ||
    params.requireStartupDialog ||
    !text ||
    isTerminalInputTooLarge(text, UNFRAMED_AGENT_INPUT_MAX_BYTES) ||
    /\p{Cc}/u.test(text) ||
    isSlashCommandDraft(text) ||
    !ptyId ||
    runtime.parts.agents.getPaneTerminalAgent(ptyId) !== 'codex'
  ) {
    return undefined
  }
  return wrapTerminalBracketedPasteText(text)
}

// A Codex menu can ignore a paste but accept its trailing Enter.
export async function assertCodexChatComposer(
  runtime: OrcaRuntimeService,
  ptyId: string
): Promise<void> {
  const { screens, agents, input, records } = runtime.parts
  await screens.trustedScreens.catchUp(ptyId)
  const screen = screens.trustedScreens.read(ptyId)
  if (
    !screen ||
    agents.getPaneTerminalAgent(ptyId) !== 'codex' ||
    records.ptysById.get(ptyId)?.lastAgentStatus === 'permission' ||
    input.terminalInputHolds.readForDelivery(ptyId, 'codex') !== null ||
    showsOpenCodexMenu({ lines: screen.lines, alternateScreen: true })
  ) {
    throw new Error('terminal_guard_not_writable')
  }
  if (screens.readCaughtUpComposerTypedText(ptyId) !== null) {
    return
  }
  // Reattached terminals can supply only a provider projection, with typed text removed from the grid.
  const row = screen.lines.findLastIndex((line) => line.startsWith('\u203a'))
  const prompt = screen.lines[row]
  if (
    prompt &&
    (isStockPlaceholder(prompt.slice(1).trim(), []) ||
      (projectedComposerDraft(screen) && projectedPromptRow(screen.lines) === row))
  ) {
    return
  }
  throw new Error('terminal_guard_not_writable')
}

const AGENT_STATUS_RECHECK_INTERVAL_MS = 150
const AGENT_STATUS_RECHECK_TIMEOUT_MS = 1_050

type AssertTerminalAgentSendableOptions = {
  runtime: OrcaRuntimeService
  handle: string
  assertWritable: () => void
}

export async function assertTerminalAgentSendable(
  options: AssertTerminalAgentSendableOptions
): Promise<void> {
  const deadline = Date.now() + AGENT_STATUS_RECHECK_TIMEOUT_MS
  while (true) {
    options.assertWritable()
    let agentStatus
    try {
      agentStatus = await options.runtime.parts.agents.getTerminalAgentStatus(options.handle)
    } catch (error) {
      if (isTerminalAgentStatusNotWritable(error)) {
        throw new Error('terminal_guard_not_writable')
      }
      throw error
    }
    options.assertWritable()
    if (agentStatus.isRunningAgent) {
      if (agentStatus.status === 'permission') {
        throw new Error('terminal_guard_permission')
      }
      if (
        await options.runtime.parts.launches.hookSilentSendGuard.isApprovalUnseen(options.handle)
      ) {
        throw new Error('terminal_guard_approval_unseen')
      }
      return
    }
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      throw new Error('terminal_guard_no_agent')
    }
    // Title/foreground caches update asynchronously; require fresh positive evidence within one wall-clock bound, including slow SSH reads.
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(AGENT_STATUS_RECHECK_INTERVAL_MS, remainingMs))
    )
  }
}

function isTerminalAgentStatusNotWritable(error: unknown): boolean {
  const message = errorMessage(error)
  return [
    'terminal_not_writable',
    'terminal_handle_stale',
    'terminal_gone',
    'terminal_exited'
  ].some((code) => message.includes(code))
}
