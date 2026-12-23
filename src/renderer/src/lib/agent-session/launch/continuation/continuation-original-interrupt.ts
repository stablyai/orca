import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { LaunchAgentInNewTabResult } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import type { AgentLaunchRoute } from '@/lib/agent-session/launch/routing/agent-launch-routing'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { waitForTerminalHandoffSubmission } from './terminal-handoff-submission'
import { watchTerminalHandoffSubmissions } from './terminal-handoff-submission-receipts'

export type ContinuationOriginalInterrupt = {
  signal: AbortSignal
  run: (signal: AbortSignal) => Promise<boolean>
}

export function supportsContinuationInterruptDestination(choice?: AgentLaunchChoice): boolean {
  return (
    choice?.executionHostId === LOCAL_EXECUTION_HOST_ID &&
    choice.agent !== 'claude' &&
    (choice.route === 'structured-native-chat' || choice.agent === 'codex')
  )
}

export function scheduleContinuationOriginalInterrupt({
  interrupt,
  result,
  route,
  startedAt,
  prompt,
  isDeliveryUnconfirmed
}: {
  interrupt: ContinuationOriginalInterrupt
  result: NonNullable<LaunchAgentInNewTabResult>
  route: AgentLaunchRoute
  startedAt: number
  prompt: string
  isDeliveryUnconfirmed: () => boolean
}): void {
  // The new session can activate before delivery settles and unmount the dialog.
  const observation = new AbortController()
  const tabId = result.surface.kind === 'local-terminal' ? result.surface.tabId : null
  const terminal = route === 'terminal-tui' ? result.terminalPromptTarget : undefined
  // Scope receipt retention to this handoff from launch until settlement/abort.
  const stopWatchingReceipts =
    tabId && terminal && !interrupt.signal.aborted
      ? watchTerminalHandoffSubmissions(makePaneKey(tabId, terminal.leafId))
      : null
  const releaseReceiptWatch = (): void => {
    stopWatchingReceipts?.()
  }
  if (stopWatchingReceipts) {
    interrupt.signal.addEventListener('abort', releaseReceiptWatch, { once: true })
  }
  const submitted =
    tabId && terminal
      ? terminal.started
          .then((ptyId) =>
            ptyId
              ? waitForTerminalHandoffSubmission({
                  tabId,
                  leafId: terminal.leafId,
                  ptyId,
                  startedAt,
                  prompt,
                  signal: AbortSignal.any([observation.signal, interrupt.signal])
                })
              : false
          )
          .catch(() => false)
      : null
  void (async () => {
    const receipt = await result.promptDeliveryResult
    if (
      interrupt.signal.aborted ||
      !receipt?.delivered ||
      receipt.unconfirmed ||
      isDeliveryUnconfirmed()
    ) {
      return
    }
    const settlement = await result.structuredSettlement
    const opening = settlement?.kind === 'structured' ? await settlement.promptDeliveryResult : null
    const destinationConfirmed =
      route === 'terminal-tui'
        ? (await submitted) === true
        : opening?.delivered === true && !opening.unconfirmed && !opening.inComposer
    if (interrupt.signal.aborted) {
      return
    }
    const interrupted = destinationConfirmed && (await interrupt.run(interrupt.signal))
    if (!interrupted && !interrupt.signal.aborted) {
      notifyInterruptUnconfirmed()
    }
  })()
    .catch(() => {
      if (!interrupt.signal.aborted) {
        notifyInterruptUnconfirmed()
      }
    })
    .finally(() => {
      observation.abort()
      if (stopWatchingReceipts) {
        interrupt.signal.removeEventListener('abort', releaseReceiptWatch)
        releaseReceiptWatch()
      }
    })
}

function notifyInterruptUnconfirmed(): void {
  toast.warning(
    translate(
      'components.agentSessionContinuation.interruptUnconfirmed',
      'Could not confirm the original agent was interrupted. Check its terminal.'
    )
  )
}
