import { isTuiAgent } from '../../../src/shared/agent-launch/catalog/tui-agent-config'
import type { RpcSendParams } from '../../../src/shared/rpc-contract/rpc-send-params'
import type { AutomationDraft } from './automation-draft'

export type AutomationDraftUpdateFields = RpcSendParams<'automation.update'>['updates']

export function automationDraftEditableFields(draft: AutomationDraft): AutomationDraftUpdateFields {
  return {
    name: draft.name.trim(),
    prompt: draft.prompt.trim(),
    // A saved agent this build doesn't know is never written back.
    ...(isTuiAgent(draft.agentId) ? { agentId: draft.agentId } : {}),
    rrule: draft.rrule,
    timezone: draft.timezone,
    baseBranch: draft.baseBranch || null,
    setupDecision: draft.setupDecision,
    ...(draft.setupDecision === 'run' && draft.setupTrustHash
      ? { setupTrustHash: draft.setupTrustHash }
      : {}),
    reuseSession: draft.workspaceMode === 'existing' && draft.reuseSession,
    extraAgentArgs: draft.extraAgentArgs,
    precheck: draft.precheckCommand.trim()
      ? { command: draft.precheckCommand, timeoutSeconds: Number(draft.precheckTimeout) }
      : null,
    missedRunGraceMinutes: Number(draft.grace),
    skipScheduleSpread: draft.skipScheduleSpread
  }
}
