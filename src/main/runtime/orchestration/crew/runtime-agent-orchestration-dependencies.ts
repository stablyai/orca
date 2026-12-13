import { MailboxWakeScheduler } from '../mailbox/mailbox-wake-scheduler'
import { readRunMailboxWakePolicy } from '../db/runs/run-mailbox-wake-policy'
import { readBotMailboxWakePolicy } from '../db/bot-requests/bot-mailbox-wake-policy'
import { parseOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { restoredMailNeedsRunningAgent } from '../mailbox/structured-pointer/restored-mail-admission'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { OrchestrationStructuredMailboxPointerDelivery } from '../mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import type { RuntimeMessageWaiter } from '../mailbox/runtime-message-waiters'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { captureOrchestrationTerminalCandidates } from './orchestration-terminal-candidates'
import {
  mintAgentStatusFleetEvidence,
  type ObservedAgentStatusPaneIdentity
} from '../../../ipc/agent-hooks/agent-status-ipc-boundary'
import { readAgentOrchestrationProjectionRecords } from '../addressing/orchestration-fleet-agent-status-snapshot'
import type { RuntimeAgentOrchestrationDependencies } from './runtime-agent-orchestration-projection'
import { OrcaRuntimeWithPersonSessionTabWrites } from '../../session-tabs/person/person-session-tab-writes'
import type { ForegroundShellProbe } from '../mailbox/routing/mailbox-delivery-target'
import type { AgentStatusOrchestrationContext } from '../../../../shared/agent-status/contracts/agent-status-types'
import type {
  TerminalIdentityRawInputs,
  TerminalIdentityReadContext
} from '../../terminal/query/terminal-identity-read-context'

export abstract class OrcaRuntimeWithAgentOrchestrationDependencies extends OrcaRuntimeWithPersonSessionTabWrites {
  protected _orchestrationDb: OrchestrationDb | null = null
  protected abstract readonly orchestrationStructuredMailboxPointerDelivery: OrchestrationStructuredMailboxPointerDelivery<RuntimeMessageWaiter>

  protected readonly mailboxWakeScheduler = new MailboxWakeScheduler({
    policyFor: (handle) => {
      const db = this._orchestrationDb
      if (!db) {
        return undefined
      }
      if (handle.startsWith('run:')) {
        return readRunMailboxWakePolicy(db, handle.slice('run:'.length))
      }
      const sessionId = parseOrcaSessionAddress(handle)
      return sessionId ? readBotMailboxWakePolicy(db, sessionId) : undefined
    },
    redrive: (handle) => {
      const structured = this.orchestrationStructuredMailboxPointerDelivery
      // A timer isn't a new arrival. Preserve restart restrictions until one actually arrives.
      if (restoredMailNeedsRunningAgent(handle)) {
        return structured.deliverRestoredForHandle(handle)
      }
      return this.deliverPendingMessagesForHandle(handle)
    }
  })

  abstract retrySleptMailboxWakes(): void
  /** Whether a shell, not the pane's agent, is in front; see OrchestrationMailboxDeliveryTarget. */
  protected abstract mailForegroundShellProbe(ptyId: string): ForegroundShellProbe | null
  protected abstract requestSleptMailboxWake(
    mailbox: string,
    reservedTypes?: ReadonlySet<string>
  ): void
  abstract getAgentStatusTerminalHandleForPaneKey(paneKey: string): string | undefined
  abstract getAgentStatusOrchestrationContextForPaneKey(
    paneKey: string
  ): AgentStatusOrchestrationContext | undefined
  abstract readonly readObservedAgentStatusPaneIdentityFn: (
    paneKey: string
  ) => ObservedAgentStatusPaneIdentity
  abstract createTerminalIdentityReadContext(
    inputs?: TerminalIdentityRawInputs
  ): TerminalIdentityReadContext

  protected agentOrchestrationDependencies(bound?: Partial<RuntimeAgentOrchestrationDependencies>) {
    return {
      ...(!bound
        ? {
            openReadDependencies: () => {
              const context = this.createTerminalIdentityReadContext()
              return this.agentOrchestrationDependencies({
                paneOf: (pty) => context.paneOf(pty),
                capturePaneOf: () => context.paneOf,
                issueLeafHandle: (leaf) => this.issueHandle(leaf, context),
                issuePtyHandle: (pty) => this.issuePtyHandle(pty, context),
                getWorktreeId: (handle) => this.getTerminalWorktreeIdForHandle(handle, context),
                getHandleForPaneKey: (pane) => this.getTerminalHandleForPaneKey(pane, context),
                getPaneKey: (handle) => this.getPaneKeyForTerminalHandle(handle, context),
                getDispatchAuthority: (handle) =>
                  this.getOrchestrationDispatchAuthority(handle, context),
                getAgentStatusSnapshot: () =>
                  this.getOrchestrationFleetAgentStatusSnapshot(context),
                getAgentStatusForPaneKey: (paneKey, contextForPane) =>
                  (this.publicPaneStatusFn?.(paneKey) ?? []).map((entry) =>
                    mintAgentStatusFleetEvidence(
                      entry,
                      {
                        getAgentStatusTerminalHandleForPaneKey: (pane) =>
                          this.getTerminalHandleForPaneKey(pane, context) ?? undefined,
                        getTerminalProcessIncarnation: (handle) =>
                          this.getTerminalProcessIncarnation(handle, context),
                        getAgentStatusOrchestrationContextForPaneKey:
                          contextForPane ??
                          ((pane) => this.getAgentStatusOrchestrationContextForPaneKey(pane))
                      },
                      this.readObservedAgentStatusPaneIdentityFn(paneKey)
                    )
                  ),
                getSessionRecords: () => readAgentOrchestrationProjectionRecords(context)
              })
            }
          }
        : {}),
      captureTerminalCandidates: () =>
        captureOrchestrationTerminalCandidates({
          leaves: this.leaves,
          ptys: this.ptysById,
          leafKey: (tab, leaf) => this.getLeafKey(tab, leaf),
          leavesForId: (id) => this.terminalIdentity.paneCandidates.leavesForId(id),
          capturePaneOf: () => this.captureTerminalPaneReader(),
          ...(!ORCA_LAYOUT_OWNER_IS_MAIN
            ? {
                ptysForPane: (pane: string) =>
                  this.terminalIdentity.paneCandidates.ptysForPane(pane),
                paneOf: (pty: Parameters<typeof this.paneOfPty>[0]) => this.paneOfPty(pty)
              }
            : {}),
          makePaneKey: (leaf) => this.makeRuntimePaneKey(leaf),
          issueLeaf: (leaf) => this.issueHandle(leaf),
          issuePty: (pty) => this.issuePtyHandle(pty)
        }),
      getDb: () => this.getOrchestrationDbIfAvailable(),
      getLeaves: () => this.leaves.values(),
      getPtys: () => this.ptysById.values(),
      paneOf: (pty) => this.paneOfPty(pty),
      capturePaneOf: () => this.captureTerminalPaneReader(),
      issueLeafHandle: (leaf) => this.issueHandle(leaf),
      issuePtyHandle: (pty) => this.issuePtyHandle(pty),
      makePaneKey: (leaf) => this.makeRuntimePaneKey(leaf),
      getWorktreeId: (handle) => this.getTerminalWorktreeIdForHandle(handle),
      getHandleForPaneKey: (paneKey) => this.getTerminalHandleForPaneKey(paneKey),
      getPaneKey: (handle) => this.getPaneKeyForTerminalHandle(handle),
      getDispatchAuthority: (handle) => this.getOrchestrationDispatchAuthority(handle),
      getAgentStatusSnapshot: () => this.getOrchestrationFleetAgentStatusSnapshot(),
      getAgentStatusForPaneKey: (paneKey, contextForPane) =>
        (this.publicPaneStatusFn?.(paneKey) ?? []).map((entry) =>
          mintAgentStatusFleetEvidence(
            entry,
            {
              getAgentStatusTerminalHandleForPaneKey: (pane) =>
                this.getAgentStatusTerminalHandleForPaneKey(pane),
              getTerminalProcessIncarnation: (handle) => this.getTerminalProcessIncarnation(handle),
              getAgentStatusOrchestrationContextForPaneKey:
                contextForPane ??
                ((pane) => this.getAgentStatusOrchestrationContextForPaneKey(pane))
            },
            this.readObservedAgentStatusPaneIdentityFn(paneKey)
          )
        ),
      getSessionRecords: () => readAgentOrchestrationProjectionRecords(),
      ...bound
    } satisfies RuntimeAgentOrchestrationDependencies
  }
}
