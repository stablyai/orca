import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  AgentSessionOperationClaim,
  AgentSessionOperationDecision
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import { applyAgentSessionPermissionBackfill } from '../ownership/agent-session-permission-backfill'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  commitAgentSessionReservation,
  type AgentSessionReserveRequest,
  type AgentSessionReserveResult
} from '../ownership/agent-session-reservation-admission'
import {
  admitAgentSessionOperationInto,
  admitAgentSessionGlobalOperationInto,
  admitAgentSessionMutationOperation,
  admitAndClaimAgentSessionOperationInto,
  claimAgentSessionOperationInto,
  type AgentSessionMutationOperationAdmission,
  type AgentSessionMutationOperationDecision,
  type AgentSessionOperationAdmission
} from '../ownership/agent-session-operation-admission'
import {
  applyAgentSessionRestartProbes,
  type AgentSessionRestartProbe
} from '../ownership/agent-session-restart-reconciliation'
import {
  renewAgentSessionLeases,
  type AgentSessionLeaseRenewal
} from '../ownership/agent-session-lease-renewal'
import {
  settleFailedAgentSessionAcquisition,
  settleFailedAgentSessionPostAcquisitionAttachment,
  type AgentSessionFailedAcquisitionSettlement
} from '../ownership/agent-session-acquisition-failure-settlement'
import {
  backfillAgentSessionBackground,
  initializeAgentSessionTabs,
  effectiveAgentSessionTabs,
  setAgentSessionTabVisibility,
  showAgentSessionTabs
} from './agent-session-tab-table'
import {
  clearAgentSessionUserClosedStamps,
  setAgentSessionUserDone,
  stampAgentSessionTabChange,
  unlistAgentSessionChats
} from './agent-session-tab-change-stamps'
import { commitAgentSessionFounding } from './agent-session-founding-admission'
import {
  forgetAgentSessionChat,
  forgetIdleAgentSessionRecord,
  type AgentSessionChatForget,
  type AgentSessionIdleForget
} from './agent-session-record-forget'
import {
  replaceAtRestAgentSessionOptionsBatch,
  type AtRestAgentSessionOptionsReplacement
} from './agent-session-record-options'
import {
  rekeyAgentSessionRecordWorkspaces,
  type AgentSessionWorkspaceRekey,
  type AgentSessionWorkspaceRekeyApplied
} from './agent-session-workspace-rekey'
import type { AgentSessionStoreState } from './agent-session-store-state'

export type AgentSessionStoreCommand =
  | {
      kind: 'reserve' | 'found'
      request: Omit<AgentSessionReserveRequest, 'spawnToken'> & { spawnToken: string }
      leaseTtlMs: number
      legacyTabIds: readonly string[]
      refuseReplay?: boolean
    }
  | { kind: 'failed-acquisition'; args: AgentSessionFailedAcquisitionSettlement; attached: boolean }
  | { kind: 'renew'; renewals: readonly AgentSessionLeaseRenewal[]; leaseTtlMs: number }
  | { kind: 'replace-options-batch'; replacements: readonly AtRestAgentSessionOptionsReplacement[] }
  | {
      kind: 'rekey-workspace-locations'
      sessionIds: readonly string[]
      rekeys: readonly AgentSessionWorkspaceRekey[]
    }
  | { kind: 'restart'; probes: ReadonlyMap<string, AgentSessionRestartProbe>; now: number }
  | { kind: 'admit' | 'global-admit' | 'admit-launch'; args: AgentSessionOperationAdmission }
  | { kind: 'admit-mutation'; args: AgentSessionMutationOperationAdmission }
  | { kind: 'claim'; args: { callerKey: string; operationId: string } }
  | { kind: 'tabs-initialize'; legacyTabIds: readonly string[] }
  | { kind: 'tabs-hide'; sessionIds: readonly string[]; legacyTabIds: readonly string[] }
  | { kind: 'tabs-show'; sessionIds: readonly string[]; legacyTabIds: readonly string[] }
  | {
      kind: 'tab-visibility'
      writerFence?: Int32Array
      sessionId: string
      visible: boolean
      tabId?: string
      legacyTabIds: readonly string[]
      /** Hide the tab but keep the chat open. */
      background?: true
      /** The user closed the tab: the chat stays listed as closed. */
      userClose?: true
      now?: number
    }
  | { kind: 'unlist-chats'; sessionIds: readonly string[] }
  | { kind: 'user-done'; sessionId: string; done: boolean; tabless: boolean; now: number }
  | { kind: 'tabs-background-backfill'; sessionIds: readonly string[] }
  | { kind: 'permission-backfill'; fullAccess: ReadonlyMap<string, boolean> }
  | ({
      kind: 'forget-idle'
      legacyTabIds: readonly string[]
      /** Holds no tab and isn't open in the background: the writer then never loads the tab index. */
      tabless?: boolean
    } & AgentSessionIdleForget)
  | ({ kind: 'forget-chat'; legacyTabIds: readonly string[] } & AgentSessionChatForget)

type AgentSessionStoreCommandResultMap = {
  reserve: AgentSessionReserveResult
  found: AgentSessionReserveResult
  'failed-acquisition': AgentSessionRecord
  renew: AgentSessionRecord[]
  restart: Map<string, AgentSessionRecord>
  admit: AgentSessionOperationDecision
  'global-admit': AgentSessionOperationDecision
  'admit-launch': {
    decision: AgentSessionOperationDecision
    claim: AgentSessionOperationClaim | null
  }
  'admit-mutation': AgentSessionMutationOperationDecision
  claim: AgentSessionOperationClaim
  'tab-visibility': string | null
  'tabs-background-backfill': string[]
  'replace-options-batch': string[]
  'rekey-workspace-locations': AgentSessionWorkspaceRekeyApplied[]
  'forget-idle': boolean
  'forget-chat': boolean
}

export type AgentSessionStoreCommandResult<C extends AgentSessionStoreCommand> =
  C['kind'] extends keyof AgentSessionStoreCommandResultMap
    ? AgentSessionStoreCommandResultMap[C['kind']]
    : void

export function agentSessionStoreCommandSelection(command: AgentSessionStoreCommand): {
  recordIds: string[]
  operation?: { callerKey: string; operationId: string }
  adoptedNativeId?: string
  legacyRecordIds?: readonly string[]
  missingPermission?: boolean
  allCallers?: boolean
  tabs?: boolean
  pruneAt?: number
} {
  switch (command.kind) {
    case 'reserve':
    case 'found':
      return {
        recordIds: [command.request.sessionId],
        operation: command.request.operation,
        adoptedNativeId: command.request.adoptedHandleLink?.handle.nativeId,
        legacyRecordIds: command.legacyTabIds,
        tabs: true,
        pruneAt: command.request.now
      }
    case 'failed-acquisition':
      return { recordIds: [command.args.sessionId], operation: command.args }
    case 'renew':
      return { recordIds: command.renewals.map((renewal) => renewal.sessionId) }
    case 'replace-options-batch':
      return { recordIds: command.replacements.map((entry) => entry.sessionId) }
    case 'rekey-workspace-locations':
    case 'unlist-chats':
      return { recordIds: [...command.sessionIds] }
    case 'user-done':
      return { recordIds: [command.sessionId] }
    case 'restart':
      return { recordIds: [...command.probes.keys()], pruneAt: command.now }
    case 'admit':
    case 'global-admit':
    case 'admit-launch':
    case 'claim':
      return {
        recordIds: [],
        operation: command.args,
        allCallers: command.kind === 'global-admit',
        ...('now' in command.args ? { pruneAt: command.args.now } : {})
      }
    case 'admit-mutation':
      return {
        recordIds: [command.args.envelope.sessionId],
        operation: {
          callerKey: command.args.callerKey,
          operationId: command.args.envelope.clientOperationId
        },
        allCallers: command.args.operationIdScope === 'global',
        pruneAt: command.args.now
      }
    case 'tabs-hide':
    case 'tabs-initialize':
      return { recordIds: [], legacyRecordIds: command.legacyTabIds, tabs: true }
    case 'tabs-show':
      return {
        recordIds: [...command.sessionIds],
        legacyRecordIds: command.legacyTabIds,
        tabs: true
      }
    case 'tab-visibility':
      return { recordIds: [command.sessionId], legacyRecordIds: command.legacyTabIds, tabs: true }
    case 'tabs-background-backfill':
      return { recordIds: [...command.sessionIds], tabs: true }
    case 'permission-backfill':
      return { recordIds: [], missingPermission: true }
    case 'forget-idle':
      return {
        recordIds: [command.sessionId],
        legacyRecordIds: command.tabless === true ? [] : command.legacyTabIds,
        tabs: command.tabless !== true
      }
    case 'forget-chat':
      return {
        recordIds: [...command.sessionIds],
        legacyRecordIds: command.legacyTabIds,
        tabs: true
      }
  }
}

export function applyAgentSessionStoreCommand(
  state: AgentSessionStoreState,
  command: AgentSessionStoreCommand
): unknown {
  switch (command.kind) {
    case 'reserve':
      return commitAgentSessionReservation(
        state,
        command.request,
        command.leaseTtlMs,
        command.legacyTabIds
      )
    case 'found': {
      const result = commitAgentSessionFounding(state, command.request, command.legacyTabIds)
      if (command.refuseReplay && result.disposition === 'replayed') {
        throw agentSessionRefusalError('agent_session_operation_unknown', {
          reason: 'outcomeUnknown'
        })
      }
      return result
    }
    case 'failed-acquisition':
      return command.attached
        ? settleFailedAgentSessionPostAcquisitionAttachment(state, command.args)
        : settleFailedAgentSessionAcquisition(state, command.args)
    case 'renew':
      return renewAgentSessionLeases(state, command.renewals, command.leaseTtlMs)
    case 'replace-options-batch':
      return replaceAtRestAgentSessionOptionsBatch(state.records, command.replacements)
    case 'rekey-workspace-locations':
      return rekeyAgentSessionRecordWorkspaces(state.records, command.rekeys)
    case 'restart':
      return applyAgentSessionRestartProbes(state, command.probes, command.now)
    case 'admit':
      return admitAgentSessionOperationInto(state, command.args)
    case 'global-admit':
      return admitAgentSessionGlobalOperationInto(state, command.args)
    case 'admit-launch':
      return admitAndClaimAgentSessionOperationInto(
        state,
        command.args,
        (decision) =>
          decision.decision === 'admit' ||
          (decision.decision === 'replay' && decision.row.outcome.status === 'pending')
      )
    case 'admit-mutation':
      return admitAgentSessionMutationOperation(state, command.args)
    case 'claim':
      return claimAgentSessionOperationInto(state, command.args)
    case 'tabs-initialize':
      return initializeAgentSessionTabs(state, command.legacyTabIds)
    case 'tabs-hide':
      for (const id of command.sessionIds) {
        setAgentSessionTabVisibility(state, id, false, undefined, command.legacyTabIds)
      }
      return
    case 'tabs-show':
      showAgentSessionTabs(state, command.sessionIds, command.legacyTabIds)
      return clearAgentSessionUserClosedStamps(
        state.records,
        command.sessionIds.filter((id) => state.sessionTabs?.tabIdFor(id) !== undefined)
      )
    case 'tab-visibility': {
      const retired =
        effectiveAgentSessionTabs(state, command.legacyTabIds).tabIdFor(command.sessionId) ?? null
      setAgentSessionTabVisibility(
        state,
        command.sessionId,
        command.visible,
        command.tabId,
        command.legacyTabIds,
        command.background === true
      )
      stampAgentSessionTabChange(state.records, command, retired)
      return command.visible ? (state.sessionTabs?.tabIdFor(command.sessionId) ?? null) : retired
    }
    case 'tabs-background-backfill':
      return backfillAgentSessionBackground(state, command.sessionIds)
    case 'unlist-chats':
      return unlistAgentSessionChats(state.records, command.sessionIds)
    case 'user-done':
      return setAgentSessionUserDone(state.records, command)
    case 'forget-idle':
      return forgetIdleAgentSessionRecord(state, command, command.legacyTabIds)
    case 'forget-chat':
      return forgetAgentSessionChat(state, command, command.legacyTabIds)
    case 'permission-backfill':
      applyAgentSessionPermissionBackfill(state.records, command.fullAccess)
      return undefined
  }
}
