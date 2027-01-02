import type { AgentSessionCloudWorkers } from '#shared/agent-session/lifecycle/records/agent-session-person-choices'
import {
  applyAccountMove,
  reconcileAccountMove,
  type AccountMoveCommand
} from './agent-session-account-move'
import type {
  AgentSessionBotContextKeys,
  AgentSessionProviderConversationTitle,
  AgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionOptionsReplacement } from '#shared/agent-session/options/protocol/agent-session-options-replacement'
import {
  cancelAgentSessionUsageLimitContinue,
  clearAgentSessionUsageLimitContinue,
  type UsageLimitContinueIdentity
} from '#shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'
import type { AgentSessionRewindRecord } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import {
  deathEvidenceEndsRun,
  withEndedPooledRunPart,
  withRelayedRunIdleStopped,
  withoutRelayedRunRuntime,
  withRelayedRunRootExited
} from '#shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentSessionLastTurn } from '#shared/agent-session/lifecycle/records/agent-session-last-turn'
import {
  applyAgentSessionOwnerProof,
  type createAgentSessionOwnerProof
} from '../ownership/agent-session-owner-proof'
import { recordAgentSessionAcquisitionExit } from '../ownership/agent-session-acquisition-exit-transition'
import {
  commitAgentSessionProcessIdentity,
  evictAgentSessionOwner,
  releaseUnprovenAgentSessionOwner
} from '../ownership/agent-session-lease-transitions'
import {
  recordAgentSessionProviderHandle,
  reviseAgentSessionProviderResumePoint
} from '../ownership/agent-session-provider-handle-transition'
import { releaseAgentSessionOwnerAfterSurfaceClose } from '../ownership/agent-session-surface-release-transition'
import {
  recordAgentSessionBotContextKeys,
  recordAgentSessionInstructionsKey,
  withCompactedAgentSessionContext,
  withOpenedAgentSessionInstructionsKey,
  type AgentSessionInstructionsReceipt,
  type AgentSessionLaunchedInstructions
} from './agent-session-instructions-receipt'
import { pinAgentSessionRecordLaunchDirectory } from './agent-session-record-launch-directory-pin'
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
  applyAgentSessionProviderSwitchCommand,
  type AgentSessionProviderSwitchCommand
} from './agent-session-record-provider-switch'

type WithoutRecord<F extends (...args: never[]) => unknown> = Omit<Parameters<F>[0], 'record'>

export type AgentSessionPersonChoiceCommand =
  | { kind: 'skip-async-questions'; itemId: string }
  | { kind: 'cloud-workers'; value: AgentSessionCloudWorkers }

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
      allowUserSource?: boolean
      expectedUserNameVersion?: number
      now: number
    }
  | { kind: 'launch-directory'; launchDirectory: string; now: number }
  | { kind: 'options'; args: AgentSessionOptionsReplacement }
  | { kind: 'pick-option'; args: AgentSessionOptionPick }
  | { kind: 'opencode-profile-removed'; id: string; integrations: string[] }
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
      launched?: AgentSessionLaunchedInstructions | null
    }
  | { kind: 'instructions-key'; receipt: AgentSessionInstructionsReceipt }
  | { kind: 'context-compacted'; fence?: number }
  | { kind: 'bot-context-keys'; keys: AgentSessionBotContextKeys; instructionsKey?: string }
  | { kind: 'resume-point'; args: WithoutRecord<typeof reviseAgentSessionProviderResumePoint> }
  | {
      kind: 'release-surface'
      args: WithoutRecord<typeof releaseAgentSessionOwnerAfterSurfaceClose>
    }
  | { kind: 'cancel-continue'; cut: UsageLimitContinueIdentity }
  | { kind: 'clear-cancel-continue'; cut: UsageLimitContinueIdentity }
  | AgentSessionPersonChoiceCommand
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
  | { kind: 'run-idle-stopped'; instance: string; relayId: string }
  | { kind: 'gone-run-settled'; fence: number }
  | AccountMoveCommand
  | AgentSessionProviderSwitchCommand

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
        (command.allowUserSource
          ? record.conversationNameSource !== 'user'
          : record.conversationNameSource === 'user') ||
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
    case 'opencode-profile-removed': {
      const home = record.accountHome
      next =
        'locator' in home &&
        home.locator.kind === 'managed' &&
        home.locator.managedProfileId.toLowerCase() === command.id &&
        !record.options?.model
          ? {
              ...record,
              accountHome: {
                ...home,
                locator: { ...home.locator, requiredIntegrations: command.integrations }
              }
            }
          : record
      break
    }
    case 'ran-options':
      next = recordAgentSessionRanOptions(record, command.args)
      break
    case 'process':
      next = commitAgentSessionProcessIdentity({ ...command.args, record })
      break
    case 'account-move':
      next = applyAccountMove(record, command)
      break
    case 'prove':
      next = applyAgentSessionOwnerProof(record, command.args, command.leaseTtlMs)
      next = reconcileAccountMove(record, next, command.args.launchAccount.kind)
      break
    case 'evict':
      next = evictAgentSessionOwner({ ...command.args, record })
      break
    case 'release-unproven':
      next = releaseUnprovenAgentSessionOwner({ ...command.args, record })
      break
    case 'provider-handle':
      next = withOpenedAgentSessionInstructionsKey(
        recordAgentSessionProviderHandle({ ...command.args, record }),
        command.launched,
        command.args.link
      )
      break
    case 'instructions-key':
      next = recordAgentSessionInstructionsKey(record, command.receipt)
      break
    case 'context-compacted':
      next = withCompactedAgentSessionContext(record, command.fence)
      break
    case 'bot-context-keys':
      next = recordAgentSessionBotContextKeys(record, command.keys, command.instructionsKey)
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
    case 'cloud-workers':
      next = { ...record, cloudWorkers: command.value }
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
    case 'run-idle-stopped':
      next = withRelayedRunIdleStopped(record, command.instance, command.relayId)
      break
    case 'gone-run-settled':
      // The run's own death evidence already ends recovery; a live owner is a later run's.
      next =
        !deathEvidenceEndsRun(record.lease.deathEvidence, command.fence) &&
        (record.lease.ownerProcess === null || record.lease.handoffStage === 'recovering')
          ? withoutRelayedRunRuntime(record, command.fence)
          : record
      break
    case 'commit-provider-switch':
      next = applyAgentSessionProviderSwitchCommand(record, command)
      if (record.provider === command.commit.provider) {
        if (record.defaultSwitchDismissedAt !== undefined) {
          next.defaultSwitchDismissedAt = record.defaultSwitchDismissedAt
        }
        if (record.confirmedHomeKey !== undefined) {
          next.confirmedHomeKey = record.confirmedHomeKey
        }
      }
      break
    case 'clear-provider-handoff':
    case 'staged-target-selection':
      next = applyAgentSessionProviderSwitchCommand(record, command)
      break
    case 'exit-observed':
      next =
        record.lease.claimStatus === 'released' &&
        record.lease.deathEvidence?.kind === 'kill-delivered' &&
        record.lease.deathEvidence.ownerFence === command.fence
          ? withRelayedRunRootExited(
              {
                ...record,
                lease: {
                  ...record.lease,
                  deathEvidence: {
                    ...record.lease.deathEvidence,
                    kind: 'exit-observed',
                    observedAt: command.observedAt
                  }
                }
              },
              command.fence
            )
          : record
  }
  return { record: next, result: next }
}
