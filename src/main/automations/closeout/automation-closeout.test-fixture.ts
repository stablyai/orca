import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type {
  AutomationCloseoutBinding,
  AutomationCompletionReceipt
} from '../../../shared/automations/history/automation-run-closeout'
import { captureAutomationRunCloseout } from './automation-run-closeout'

export const policy = { enabled: true, activationId: 'activation-1', activatedAt: 100 } as const
export const binding: AutomationCloseoutBinding = {
  automationId: 'automation-1',
  runId: 'run-1',
  workspaceId: 'folder:fixture',
  sessionId: 'fresh-run-session',
  homeSessionId: 'existing-home',
  launchOperationId: 'native-launch-1',
  promptMessageId: 'native-prompt-1',
  runtimeFence: 3,
  contextGeneration: 1
}

export function runFixture(): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'automation-1',
    title: 'Fixture run',
    scheduledFor: 101,
    status: 'dispatching',
    trigger: 'scheduled',
    workspaceId: 'folder:fixture',
    sessionKind: 'chat',
    chatSessionId: 'fresh-run-session',
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 101,
    dispatchedAt: 101,
    createdAt: 101
  }
}

export function ownedRun(): AutomationRun {
  const run = runFixture()
  const closeout = captureAutomationRunCloseout(run, policy, {
    origin: 'fresh-local-chat',
    binding,
    protectedSession: false
  })
  if (!closeout) {
    throw new Error('Fixture native launch was refused.')
  }
  return { ...run, closeout }
}

export function receiptFixture(): AutomationCompletionReceipt {
  return {
    schemaVersion: 1,
    receiptId: 'business-receipt-1',
    jobKey: 'local-inventory',
    kind: 'completion',
    outcome: 'no-work',
    completedAt: 102,
    summary: 'No pending work.',
    openWork: [],
    sources: ['fixture:inventory'],
    evidence: [{ uri: 'fixture:completion-evidence' }],
    artifacts: [],
    recovery: 'orca_session_id:fresh-run-session'
  }
}
