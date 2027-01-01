import type { z } from 'zod'
import type { TerminalSend } from '#shared/rpc-contract/terminal/terminal-unary-params'
import type { OrcaRuntimeService } from '../../../orca-runtime'

/** For a card's choice, checked right before its bytes go out: they answer whatever the terminal asks by then,
 *  which must still be what the card showed. */
export function answeredPromptAssertion(
  params: Pick<z.infer<typeof TerminalSend>, 'requireStartupDialog' | 'requireInteractivePrompt'>,
  runtime: Pick<OrcaRuntimeService, 'parts'>
): ((ptyId?: string) => void) | undefined {
  const { requireStartupDialog, requireInteractivePrompt } = params
  const { agents, records } = runtime.parts
  if (requireStartupDialog !== undefined) {
    return (ptyId) => {
      if (!ptyId || !agents.claimStartupDialogChoice(ptyId, requireStartupDialog)) {
        throw new Error('terminal_guard_not_writable')
      }
    }
  }
  if (requireInteractivePrompt === undefined) {
    return undefined
  }
  return (ptyId) => {
    const paneKeys = ptyId ? [...records.collectAgentStatusPaneKeysForPty(ptyId)] : []
    const asked = paneKeys
      .flatMap((paneKey) => agents.getAgentStatusRowsForPane(paneKey))
      .flatMap((row) => row.interactivePrompt ?? [])
    // No question on record proves nothing: a row can lag its screen.
    if (asked.length > 0 && !asked.includes(requireInteractivePrompt)) {
      throw new Error('terminal_guard_not_writable')
    }
  }
}
