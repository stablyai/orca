import type {
  AgentSessionProviderConversationTitle,
  AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  AgentSessionInstructionBaseline,
  AgentSessionInstructionPolicy
} from '../../../../shared/agent-session/agent-session-instruction-policy'
import { sameInstructionBaseline } from '../../../../shared/agent-session/agent-session-instruction-policy'
import { agentSessionInstructionScope } from './agent-session-instruction-scope'
import {
  recordOpenedInstructionPolicy,
  priorInstructionComparison,
  type OpenedInstructionPolicy
} from './agent-session-opened-instruction-policy'
import type { AgentSessionOptionsReplacement } from '../../../../shared/agent-session/options/protocol/agent-session-options-replacement'
import { withAcquiredAgentSessionAccount } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import {
  cancelAgentSessionUsageLimitContinue,
  clearAgentSessionUsageLimitContinue,
  type UsageLimitContinueIdentity
} from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import type { AgentSessionRewindRecord } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { withEndedPooledRunPart } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentSessionLastTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-last-turn'
import {
  launchedAgentSessionAccount,
  withMovedAccountHome,
  type createAgentSessionOwnerProof
} from '../ownership/agent-session-owner-proof'
import { recordAgentSessionAcquisitionExit } from '../ownership/agent-session-acquisition-exit-transition'
import {
  commitAgentSessionProcessIdentity,
  evictAgentSessionOwner,
  proveAgentSessionOwner,
  releaseUnprovenAgentSessionOwner
} from '../ownership/agent-session-lease-transitions'
import {
  recordAgentSessionProviderHandle,
  reviseAgentSessionProviderResumePoint
} from '../ownership/agent-session-provider-handle-transition'
import { releaseAgentSessionOwnerAfterSurfaceClose } from '../ownership/agent-session-surface-release-transition'
import {
  recordAgentSessionInstructionsKey,
  withOpenedAgentSessionInstructionsKey,
  type AgentSessionInstructionsReceipt
} from './agent-session-instructions-receipt'
import { pinAgentSessionRecordLaunchDirectory } from './agent-session-record-launch-directory'
import {
  pickAgentSessionOption,
  recordAgentSessionRanOptions,
  replaceAgentSessionRecordOptions,
  type AgentSessionOptionPick,
  type AgentSessionRanOptions
} from './agent-session-record-options'
import {
  setAgentSessionRecordConversationName,
  setAgentSessionRecordProviderConversationTitle,
  setAgentSessionRecordUserName,
  type AgentSessionUserNameExpectation,
  type AgentSessionUserNameWrite
} from './agent-session-record-conversation-name'
import {
  clearAgentSessionProviderHandoff,
  commitAgentSessionProviderSwitch,
  type AgentSessionProviderSwitchCommit
} from './agent-session-record-provider-switch'

type WithoutRecord<F extends (...args: never[]) => unknown> = Omit<Parameters<F>[0], 'record'>

export type AgentSessionRecordCommand =
  | { kind: 'name'; name: string | null; now: number }
  | {
      kind: 'provider-title'
      title: AgentSessionProviderConversationTitle | null
      provider?: string
      now: number
    }
  | {
      kind: 'user-name'
      name: string
      write: AgentSessionUserNameWrite
      now: number
      expectation?: AgentSessionUserNameExpectation
    }
  | {
      kind: 'name-if-current'
      name: string | null
      expected?: string | null
      contextId: string | null
      now: number
    }
  | { kind: 'launch-directory'; launchDirectory: string; now: number }
  | { kind: 'options'; args: AgentSessionOptionsReplacement }
  | { kind: 'pick-option'; args: AgentSessionOptionPick }
  | { kind: 'ran-options'; args: AgentSessionRanOptions }
  | { kind: 'process'; args: WithoutRecord<typeof commitAgentSessionProcessIdentity> }
  | {
      kind: 'prove'
      args: Parameters<ReturnType<typeof createAgentSessionOwnerProof>>[0]
      leaseTtlMs: number
    }
  | { kind: 'evict'; args: WithoutRecord<typeof evictAgentSessionOwner> }
  | { kind: 'release-unproven'; args: WithoutRecord<typeof releaseUnprovenAgentSessionOwner> }
  | {
      kind: 'provider-handle'
      args: WithoutRecord<typeof recordAgentSessionProviderHandle>
      /** The launch's instructions, recorded when the open confirms the agent was given them. */
      launched?: { key: string; rebuilt: boolean } | null
      instruction?: OpenedInstructionPolicy
    }
  | {
      kind: 'instruction-pending'
      account: string
      policy: AgentSessionInstructionPolicy
      priorOperationId?: string
    }
  | {
      kind: 'instruction-baseline'
      expected: AgentSessionInstructionPolicy
      baseline: AgentSessionInstructionBaseline
    }
  | { kind: 'instructions-key'; receipt: AgentSessionInstructionsReceipt }
  | { kind: 'resume-point'; args: WithoutRecord<typeof reviseAgentSessionProviderResumePoint> }
  | {
      kind: 'release-surface'
      args: WithoutRecord<typeof releaseAgentSessionOwnerAfterSurfaceClose>
    }
  | { kind: 'cancel-continue'; cut: UsageLimitContinueIdentity }
  | { kind: 'clear-cancel-continue'; cut: UsageLimitContinueIdentity }
  | { kind: 'skip-async-questions'; itemId: string }
  | { kind: 'last-turn'; lastTurn?: AgentSessionLastTurn }
  | { kind: 'rewind'; fence: number; rewind: AgentSessionRewindRecord }
  | { kind: 'sleep'; now: number; fence: number }
  | {
      kind: 'acquisition-exit'
      receipt: Parameters<typeof recordAgentSessionAcquisitionExit>[1]
      fence: number
      now: number
      deathEvidenceKind?: 'kill-delivered'
    }
  | { kind: 'exit-observed'; fence: number; observedAt: number }
  | { kind: 'pooled-run-part-ended'; workload: string }
  | { kind: 'commit-provider-switch'; commit: AgentSessionProviderSwitchCommit }
  | { kind: 'clear-provider-handoff'; now: number; expectedSwitchFence?: number | null }

export type AgentSessionRecordCommandResult<C extends AgentSessionRecordCommand> = C extends {
  kind: 'user-name'
}
  ? { record: AgentSessionRecord; applied: boolean; changed: boolean }
  : C extends { kind: 'name-if-current' | 'sleep' }
    ? AgentSessionRecord | null
    : AgentSessionRecord

export function applyAgentSessionRecordCommand(
  record: AgentSessionRecord,
  command: AgentSessionRecordCommand
): {
  record: AgentSessionRecord
  result: AgentSessionRecordCommandResult<AgentSessionRecordCommand>
} {
  let next: AgentSessionRecord
  switch (command.kind) {
    case 'name':
      next = setAgentSessionRecordConversationName(record, command.name, command.now)
      break
    case 'provider-title':
      next = setAgentSessionRecordProviderConversationTitle(
        record,
        command.title,
        command.now,
        command.provider
      )
      break
    case 'user-name': {
      const result = setAgentSessionRecordUserName(
        record,
        command.name,
        command.write,
        command.now,
        command.expectation
      )
      return { record: result.record, result }
    }
    case 'name-if-current':
      if (
        record.conversationNameSource === 'user' ||
        (command.expected !== undefined &&
          (record.conversationName ?? null) !== command.expected) ||
        (record.providerContextBoundary?.operationId ?? null) !== command.contextId
      ) {
        return { record, result: null }
      }
      next = setAgentSessionRecordConversationName(record, command.name, command.now)
      break
    case 'launch-directory':
      next = pinAgentSessionRecordLaunchDirectory(record, command.launchDirectory, command.now)
      break
    case 'options':
      next = replaceAgentSessionRecordOptions(record, command.args)
      break
    case 'pick-option':
      next = pickAgentSessionOption(record, command.args)
      break
    case 'ran-options':
      next = recordAgentSessionRanOptions(record, command.args)
      break
    case 'process':
      next = commitAgentSessionProcessIdentity({ ...command.args, record })
      break
    case 'prove': {
      const { launchedAccount: _previous, ...proved } = withAcquiredAgentSessionAccount(
        proveAgentSessionOwner({
          ...command.args,
          record,
          leaseTtlMs: command.args.leaseTtlMs ?? command.leaseTtlMs
        }),
        command.args.accountAcquisition
      )
      const launchedAccount = launchedAgentSessionAccount(record, command.args)
      next = withMovedAccountHome(
        launchedAccount ? { ...proved, launchedAccount } : proved,
        record,
        command.args.movedAccountHome
      )
      break
    }
    case 'evict':
      next = evictAgentSessionOwner({ ...command.args, record })
      break
    case 'release-unproven':
      next = releaseUnprovenAgentSessionOwner({ ...command.args, record })
      break
    case 'provider-handle': {
      const started = recordAgentSessionProviderHandle({ ...command.args, record })
      next = withOpenedAgentSessionInstructionsKey(
        command.instruction
          ? recordOpenedInstructionPolicy(record, started, command.args.link, command.instruction)
          : started,
        command.launched,
        command.args.link
      )
      break
    }
    case 'instruction-pending': {
      const { account, policy, priorOperationId } = command
      const comparison = policy.comparisonAnchor
        ? priorInstructionComparison(record, policy)
        : undefined
      if (
        record.lease.runtimeFence !== policy.fence ||
        agentSessionInstructionScope(record, account) !== policy.scope ||
        record.instructionPolicy?.operationId !== priorOperationId ||
        (policy.comparisonAnchor !== undefined &&
          (comparison?.anchor !== policy.comparisonAnchor ||
            !sameInstructionBaseline(comparison.baseline, policy.baseline)))
      ) {
        throw new Error('agent_session_checkpoint_stale')
      }
      next = { ...record, instructionPolicy: { ...policy, state: 'pending' } }
      break
    }
    case 'instruction-baseline': {
      const { expected, baseline } = command
      const current = record.instructionPolicy
      next =
        current?.state === 'delivered' &&
        record.lease.runtimeFence === expected.fence &&
        current.operationId === expected.operationId &&
        current.generation === expected.generation &&
        current.scope === expected.scope &&
        current.fence === expected.fence &&
        current.anchor === expected.anchor &&
        !sameInstructionBaseline(current.baseline, baseline)
          ? { ...record, instructionPolicy: { ...current, baseline } }
          : record
      break
    }
    case 'instructions-key':
      next = recordAgentSessionInstructionsKey(record, command.receipt)
      break
    case 'resume-point':
      next = reviseAgentSessionProviderResumePoint({ ...command.args, record })
      break
    case 'release-surface':
      next = releaseAgentSessionOwnerAfterSurfaceClose({ ...command.args, record })
      break
    case 'cancel-continue':
      next = cancelAgentSessionUsageLimitContinue(record, command.cut)
      break
    case 'clear-cancel-continue':
      next = clearAgentSessionUsageLimitContinue(record, command.cut)
      break
    case 'skip-async-questions':
      next = { ...record, asyncQuestionsSkippedThrough: command.itemId }
      break
    case 'last-turn': {
      const { lastTurn: previous, ...rest } = record
      next = command.lastTurn ? { ...rest, lastTurn: command.lastTurn } : previous ? rest : record
      break
    }
    case 'rewind':
      if (record.lease.runtimeFence !== command.fence) {
        throw new Error('agent_session_checkpoint_stale')
      }
      next = { ...record, rewind: command.rewind }
      break
    case 'sleep':
      if (record.lease.runtimeFence !== command.fence) {
        throw new Error('agent_session_checkpoint_stale')
      }
      next = { ...record, sleptAt: command.now, updatedAt: command.now }
      break
    case 'acquisition-exit':
      next = recordAgentSessionAcquisitionExit(
        record,
        command.receipt,
        command.fence,
        command.now,
        command.deathEvidenceKind
      )
      break
    case 'pooled-run-part-ended':
      next = withEndedPooledRunPart(record, command.workload)
      break
    case 'commit-provider-switch':
      next = commitAgentSessionProviderSwitch(record, command.commit)
      break
    case 'clear-provider-handoff':
      next =
        command.expectedSwitchFence === undefined ||
        command.expectedSwitchFence === (record.providerSwitchedAtFence ?? null)
          ? clearAgentSessionProviderHandoff(record, command.now)
          : record
      break
    case 'exit-observed':
      next =
        record.lease.claimStatus === 'released' &&
        record.lease.deathEvidence?.kind === 'kill-delivered' &&
        record.lease.deathEvidence.ownerFence === command.fence
          ? {
              ...record,
              lease: {
                ...record.lease,
                deathEvidence: {
                  ...record.lease.deathEvidence,
                  kind: 'exit-observed',
                  observedAt: command.observedAt
                }
              }
            }
          : record
  }
  return { record: next, result: next }
}
