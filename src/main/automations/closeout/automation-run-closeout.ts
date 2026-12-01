import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type {
  AutomationCloseoutBinding,
  AutomationCloseoutHold,
  AutomationRunCloseout
} from '../../../shared/automations/history/automation-run-closeout'
import {
  automationCompletionReceiptHash,
  parseAutomationCompletionReceipt,
  verifyAutomationReceiptArtifacts
} from './automation-completion-receipt'

export type AutomationReceiptPolicy =
  | { enabled: false }
  | { enabled: true; activationId: string; activatedAt: number }

/** Call only at the actual native fresh-conversation branch, before handing over its prompt. */
export function captureAutomationRunCloseout(
  run: AutomationRun,
  policy: AutomationReceiptPolicy,
  launch: {
    origin: 'fresh-local-chat' | 'existing' | 'terminal' | 'remote'
    binding: AutomationCloseoutBinding
    protectedSession: boolean
  }
): AutomationRunCloseout | null {
  if (
    !policy.enabled ||
    run.status !== 'dispatching' ||
    run.createdAt < policy.activatedAt ||
    run.closeout !== undefined ||
    launch.origin !== 'fresh-local-chat' ||
    launch.protectedSession ||
    launch.binding.sessionId === launch.binding.homeSessionId ||
    launch.binding.runId !== run.id ||
    launch.binding.automationId !== run.automationId
  ) {
    return null
  }
  return {
    schemaVersion: 1,
    policy: { activationId: policy.activationId, activatedAt: policy.activatedAt },
    binding: structuredClone(launch.binding),
    state: 'retained',
    reason: 'awaiting-receipt'
  }
}

export function sameAutomationCloseoutBinding(
  left: AutomationCloseoutBinding,
  right: AutomationCloseoutBinding
): boolean {
  return (
    left.automationId === right.automationId &&
    left.runId === right.runId &&
    left.workspaceId === right.workspaceId &&
    left.sessionId === right.sessionId &&
    left.launchOperationId === right.launchOperationId &&
    left.promptMessageId === right.promptMessageId &&
    left.runtimeFence === right.runtimeFence &&
    left.contextGeneration === right.contextGeneration &&
    left.homeSessionId === right.homeSessionId
  )
}

function runMatchesBinding(run: AutomationRun, binding: AutomationCloseoutBinding): boolean {
  return (
    run.id === binding.runId &&
    run.automationId === binding.automationId &&
    run.workspaceId === binding.workspaceId &&
    run.chatSessionId === binding.sessionId &&
    run.sessionKind === 'chat'
  )
}

/** All completed gates still retain: the host cannot yet prove client input custody at close. */
export function automationCloseoutHold(
  run: AutomationRun,
  policy: AutomationReceiptPolicy,
  current: AutomationCloseoutBinding
): AutomationCloseoutHold {
  const closeout = run.closeout
  if (
    !closeout ||
    !runMatchesBinding(run, current) ||
    !sameAutomationCloseoutBinding(closeout.binding, current)
  ) {
    return 'identity-changed'
  }
  if (
    !policy.enabled ||
    policy.activationId !== closeout.policy.activationId ||
    policy.activatedAt !== closeout.policy.activatedAt
  ) {
    return 'policy-disabled'
  }
  if (
    run.status === 'dispatch_failed' ||
    closeout.finalTurn?.outcome === 'failed' ||
    closeout.finalTurn?.outcome === 'interrupted'
  ) {
    return 'failed-run'
  }
  const receipt = closeout.receipt
  if (!receipt) {
    return 'awaiting-receipt'
  }
  if (
    !sameAutomationCloseoutBinding(receipt.binding, current) ||
    receipt.sha256 !== automationCompletionReceiptHash(receipt.body)
  ) {
    return 'identity-changed'
  }
  if (receipt.body.outcome === 'failed') {
    return 'failed-receipt'
  }
  if (
    run.status !== 'completed' ||
    !closeout.finalTurn ||
    closeout.finalTurn.promptMessageId !== current.promptMessageId
  ) {
    return 'awaiting-final-turn'
  }
  if (run.error || closeout.returnError) {
    return 'return-failed'
  }
  if (
    !closeout.homeReturn ||
    closeout.homeReturn.homeSessionId !== current.homeSessionId ||
    closeout.homeReturn.receiptSha256 !== receipt.sha256
  ) {
    return 'awaiting-home-return'
  }
  return 'input-custody-unavailable'
}

export type AutomationReceiptStore = {
  /** Reuse the automation service's lane; do not create a competing receipt lane. */
  inAutomationLane<T>(automationId: string, operation: () => Promise<T>): Promise<T>
  readRun(automationId: string, runId: string): AutomationRun | null
  /** Commit and read back from durable storage before resolving. */
  writeCloseout(run: AutomationRun, closeout: AutomationRunCloseout): Promise<void>
  readCommittedCloseout(automationId: string, runId: string): Promise<AutomationRunCloseout | null>
  /** Resolve the actual caller/session and native run, never a binding supplied by the job. */
  currentBinding(): AutomationCloseoutBinding | null
  readArtifact(uri: string): Promise<Uint8Array>
}

/** Internal ingress only. A public adapter route must supply a verified calling session. */
export async function registerAutomationCompletionReceipt(
  store: AutomationReceiptStore,
  value: unknown
): Promise<NonNullable<AutomationRunCloseout['receipt']>> {
  const body = parseAutomationCompletionReceipt(value)
  const binding = store.currentBinding()
  if (!binding) {
    throw new Error('Automation receipt caller has no native run binding.')
  }
  await verifyAutomationReceiptArtifacts(body, store.readArtifact)
  return store.inAutomationLane(binding.automationId, async () => {
    const run = store.readRun(binding.automationId, binding.runId)
    const closeout = run?.closeout
    const current = store.currentBinding()
    if (
      !run ||
      !runMatchesBinding(run, binding) ||
      !closeout ||
      !current ||
      !sameAutomationCloseoutBinding(binding, current) ||
      !sameAutomationCloseoutBinding(binding, closeout.binding)
    ) {
      throw new Error('Automation receipt no longer belongs to this native run.')
    }
    const receipt = {
      binding: structuredClone(binding),
      body,
      sha256: automationCompletionReceiptHash(body)
    }
    if (
      closeout.receipt &&
      (!sameAutomationCloseoutBinding(closeout.receipt.binding, binding) ||
        closeout.receipt.sha256 !== receipt.sha256)
    ) {
      throw new Error('Automation run already has a different receipt.')
    }
    // Recommit identical retries too: a previous flush may have failed after updating memory.
    await store.writeCloseout(run, {
      ...closeout,
      receipt,
      state: 'retained',
      reason: closeout.receipt
        ? closeout.reason
        : body.outcome === 'failed'
          ? 'failed-receipt'
          : 'awaiting-final-turn'
    })
    const saved = await store.readCommittedCloseout(binding.automationId, binding.runId)
    if (
      !saved?.receipt ||
      !sameAutomationCloseoutBinding(saved.binding, binding) ||
      !sameAutomationCloseoutBinding(saved.receipt.binding, binding) ||
      saved.receipt.sha256 !== receipt.sha256 ||
      automationCompletionReceiptHash(saved.receipt.body) !== receipt.sha256
    ) {
      throw new Error('Automation receipt storage acknowledgement did not match.')
    }
    return structuredClone(saved.receipt)
  })
}
