import type { z } from 'zod'
import { hookRowAgentPhase } from '#shared/agent-status/lifecycle/agent-transitions'
import { threadPromptDigest } from '#shared/notifications/thread-snooze'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { TerminalSend } from '#shared/rpc-contract/terminal/terminal-unary-params'
import type { OrcaRuntimeService } from '../../../orca-runtime'

// Longer than a question takes to reach the phone. Then keys go through, as its status can be late or lost.
const JUST_ASKED_MS = 5_000

const lastAsked = new Map<string, { question: string; at: number }>()

/** Since when the pane asks this. Its agent can report the same question again and again while it waits. */
function askedSince(
  { paneKey, receivedAt, stateStartedAt }: AgentStatusIpcPayload,
  digest: string
): number {
  const question = `${stateStartedAt}:${digest}`
  const known = lastAsked.get(paneKey)
  if (known?.question === question) {
    return known.at
  }
  lastAsked.set(paneKey, { question, at: receivedAt })
  return receivedAt
}

/** For input meant for what a phone showed, checked right before its bytes go out: they answer whatever the
 *  terminal asks by then, which must still be what the person saw. */
export function answeredPromptAssertion(
  params: Pick<
    z.infer<typeof TerminalSend>,
    'requireStartupDialog' | 'requireInteractivePrompt' | 'interactivePromptSeen'
  >,
  runtime: Pick<OrcaRuntimeService, 'parts'>
): ((ptyId?: string) => void) | undefined {
  const { requireStartupDialog, requireInteractivePrompt, interactivePromptSeen } = params
  const { agents, records } = runtime.parts
  if (requireStartupDialog !== undefined) {
    return (ptyId) => {
      if (!ptyId || !agents.claimStartupDialogChoice(ptyId, requireStartupDialog)) {
        throw new Error('terminal_guard_not_writable')
      }
    }
  }
  if (requireInteractivePrompt === undefined && interactivePromptSeen === undefined) {
    return undefined
  }
  return (ptyId) => {
    const paneKeys = ptyId ? [...records.collectAgentStatusPaneKeysForPty(ptyId)] : []
    // No question on record proves nothing: a row can lag its screen.
    const asking = paneKeys
      .flatMap((paneKey) => agents.getAgentStatusRowsForPane(paneKey))
      .flatMap((row) => (row.interactivePrompt ? { ...row, asks: row.interactivePrompt } : []))
    const answersAnother =
      requireInteractivePrompt !== undefined &&
      asking.length > 0 &&
      !asking.some(({ asks }) => asks === requireInteractivePrompt)
    const answersUnseen =
      interactivePromptSeen !== undefined &&
      asking.some((row) => {
        const digest = threadPromptDigest(row.asks)
        return (
          digest !== interactivePromptSeen &&
          hookRowAgentPhase(row) === 'needs-you' &&
          Date.now() - askedSince(row, digest) < JUST_ASKED_MS
        )
      })
    if (answersAnother || answersUnseen) {
      throw new Error('terminal_guard_not_writable')
    }
  }
}
