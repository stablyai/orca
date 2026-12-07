import * as z from 'zod'
import { parseExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { ExpectedRuntimeSourceSchema } from '../../../../../src/shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  JIRA_MOBILE_DESTINATION_CAPABILITY,
  JIRA_MOBILE_SETUP,
  type JiraSetupDestination,
  type JiraSetupOpen
} from '../../../../../src/shared/work-items/jira-mobile-setup'
import { BridgeRequestOversizedError } from '../../../mobile-web-shell/bridge/client-state/bridge-client-errors'
import { hostConnectionEpoch } from '../../../query/host-status-query'
import {
  readConnectionStatusProbe,
  readRuntimeStatusProbe
} from '../../../transport/connection/runtime-status-probe'
import { hostStatusSchema } from '../../../transport/hosts/host-status-reply-schema'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { jiraAccountConnect, jiraConnectionStatusRead } from './mobile-jira-operations'

const setupBudgetMs = 25_000
const leaseBudgetMs = 5_000
const opened = z.object({
  executionHost: z.string(),
  source: ExpectedRuntimeSourceSchema,
  // A host without a name sends none or an empty one; the phone supplies its own name for it.
  label: z.string().optional(),
  flowId: z.string().uuid()
})
const prepared = z.object({ lease: z.string().uuid() })
const connected = z.object({ ok: z.literal(true) })
const refused = z.object({ jiraSetup: z.literal('not-dispatched') })
const shellStatus = hostStatusSchema
  .pick({ runtimeId: true, hostDescriptor: true, capabilities: true })
  .strip()

export type JiraSetupDraft = { siteUrl: string; email: string; apiToken: string }
export type JiraSetupOutcome =
  | { kind: 'nothing-sent'; reason: string }
  | { kind: 'not-dispatched'; reason: string }
  | { kind: 'connected' }
  | { kind: 'unknown' }

export class JiraSetupUnavailable extends Error {
  constructor(readonly reason: string) {
    super('Jira setup authority unavailable')
  }
}

function statusOf(client: RpcClient) {
  if (client.getShellHostStatus) {
    return shellStatus.safeParse(client.getShellHostStatus()).data
  }
  return readConnectionStatusProbe(client) ?? readRuntimeStatusProbe(client)
}

/** The installation the client's verified status names right now, if any. */
export function readJiraSetupInstallation(client: RpcClient): string | undefined {
  return statusOf(client)?.hostDescriptor?.installationId
}

export function supportsJiraSetup(capabilities: readonly string[], client: RpcClient | null) {
  return (
    capabilities.includes(JIRA_MOBILE_DESTINATION_CAPABILITY) &&
    client?.carriesRpcEnvelope?.() !== false
  )
}

export class JiraSetupRoute {
  private readonly abort = new AbortController()
  private readonly epoch: string
  private readonly stamp: string | undefined
  private readonly unsubscribe: (() => void)[] = []
  readonly runtimeId: string
  readonly installationId: string

  constructor(
    private readonly client: RpcClient,
    private readonly selected: () => boolean,
    onLost: () => void
  ) {
    if (!selected() || client.getState() !== 'connected') {
      throw new JiraSetupUnavailable('jira_setup_destination_changed')
    }
    const stamp = client.getJiraSetupStamp?.()
    if (client.getShellHostStatus && !stamp) {
      throw new JiraSetupUnavailable('jira_setup_shell_unavailable')
    }
    const status = statusOf(client)
    if (!status) {
      throw new JiraSetupUnavailable('jira_setup_unavailable')
    }
    if (!supportsJiraSetup(status.capabilities ?? [], client)) {
      throw new JiraSetupUnavailable('jira_setup_update_needed')
    }
    if (!status.runtimeId || !status.hostDescriptor?.installationId) {
      throw new JiraSetupUnavailable('jira_setup_unavailable')
    }
    this.runtimeId = status.runtimeId
    this.installationId = status.hostDescriptor.installationId
    this.epoch = hostConnectionEpoch(client)
    this.stamp = stamp ?? undefined
    const inspect = () => {
      if (!this.current()) {
        this.close()
        onLost()
      }
    }
    this.unsubscribe.push(client.onStateChange(inspect))
    const path = client.onConnectionPathChange?.(inspect)
    const bridge = client.onJiraSetupStampChange?.(inspect)
    if (path) {
      this.unsubscribe.push(path)
    }
    if (bridge) {
      this.unsubscribe.push(bridge)
    }
  }

  current(): boolean {
    if (
      this.abort.signal.aborted ||
      !this.selected() ||
      this.client.getState() !== 'connected' ||
      hostConnectionEpoch(this.client) !== this.epoch ||
      (this.client.getJiraSetupStamp?.() ?? undefined) !== this.stamp
    ) {
      return false
    }
    const status = statusOf(this.client)
    return (
      status?.runtimeId === this.runtimeId &&
      status.hostDescriptor?.installationId === this.installationId &&
      supportsJiraSetup(status.capabilities ?? [], this.client)
    )
  }

  close(): void {
    for (const stop of this.unsubscribe.splice(0)) {
      stop()
    }
    this.abort.abort()
  }

  async open(): Promise<JiraSetupOpen> {
    const result = opened.safeParse(await this.exchange({ phase: 'open' }))
    const tag = result.success ? parseExecutionHostId(result.data.executionHost) : null
    if (!result.success || !tag || tag.kind === 'ssh' || tag.id !== result.data.executionHost) {
      throw new JiraSetupUnavailable('jira_setup_unavailable')
    }
    if (
      tag.kind === 'local' &&
      (result.data.source.runtimeId !== this.runtimeId ||
        result.data.source.sourceId !== this.installationId)
    ) {
      throw new JiraSetupUnavailable('jira_setup_destination_changed')
    }
    return { ...result.data, label: result.data.label ?? '', executionHost: tag.id }
  }

  async connect(
    destination: JiraSetupOpen,
    readDraft: () => JiraSetupDraft | null,
    onHandoff: () => void
  ): Promise<JiraSetupOutcome> {
    let handingOff = false
    try {
      const result = prepared.safeParse(
        await this.exchange({
          phase: 'prepare',
          flowId: destination.flowId,
          source: destination.source
        })
      )
      if (!result.success) {
        throw new JiraSetupUnavailable('jira_setup_unavailable')
      }
      this.requireCurrent()
      const leaseDeadline = performance.now() + leaseBudgetMs
      const draft = readDraft()
      if (!draft) {
        throw new JiraSetupUnavailable('jira_setup_destination_changed')
      }
      const reply = await jiraAccountConnect.request(
        this.client,
        { ...draft, authType: 'cloud' },
        this.options(
          {
            executionHost: destination.executionHost,
            expectedRuntimeSource: destination.source,
            jiraSetupLease: result.data.lease,
            ...(this.stamp ? { jiraSetupStamp: this.stamp } : {})
          },
          () => {
            if (handingOff || performance.now() >= leaseDeadline) {
              throw new JiraSetupUnavailable('jira_setup_expired')
            }
            handingOff = true
            onHandoff()
          }
        )
      )
      if (!handingOff || !this.current()) {
        return handingOff ? { kind: 'unknown' } : nothingSent(this.lostReason())
      }
      return this.outcome(reply)
    } catch (error) {
      if (!handingOff || error instanceof BridgeRequestOversizedError) {
        return nothingSent(
          error instanceof JiraSetupUnavailable
            ? error.reason
            : this.client.getState() === 'connected'
              ? 'jira_setup_unavailable'
              : 'jira_setup_connection_lost'
        )
      }
      return { kind: 'unknown' }
    }
  }

  async status(destination: JiraSetupDestination) {
    const reply = await jiraConnectionStatusRead.request(
      this.client,
      undefined,
      this.options({
        executionHost: destination.executionHost,
        expectedRuntimeSource: destination.source
      })
    )
    this.requireCurrent()
    if (!reply.ok || reply._meta?.runtimeId !== destination.source.runtimeId) {
      throw new JiraSetupUnavailable('jira_setup_unavailable')
    }
    return jiraConnectionStatusRead.interpret(reply)
  }

  private requireCurrent(): void {
    if (!this.current()) {
      throw new JiraSetupUnavailable(this.lostReason())
    }
  }

  // A dropped connection is recoverable by reconnecting; any other loss means the destination moved.
  private lostReason(): string {
    return this.client.getState() === 'connected'
      ? 'jira_setup_destination_changed'
      : 'jira_setup_connection_lost'
  }

  private options(
    envelope?: SendRequestOptions['envelope'],
    onSend?: () => void
  ): SendRequestOptions {
    return {
      signal: this.abort.signal,
      failWhenDisconnected: true,
      beforeSend: () => {
        this.requireCurrent()
        onSend?.()
      },
      ...(envelope ? { envelope } : {})
    }
  }

  private async exchange(
    params:
      | { phase: 'open' }
      | { phase: 'prepare'; flowId: string; source: JiraSetupOpen['source'] }
  ): Promise<unknown> {
    this.requireCurrent()
    // This connection-scoped RPC is consumed before the dispatcher registry.
    const reply = await this.client.sendRequest(JIRA_MOBILE_SETUP, params, {
      ...this.options(this.stamp ? { jiraSetupStamp: this.stamp } : undefined),
      timeoutMs: setupBudgetMs
    })
    this.requireCurrent()
    if (!reply.ok) {
      throw new JiraSetupUnavailable(reply.error.code)
    }
    if (reply._meta?.runtimeId !== this.runtimeId) {
      throw new JiraSetupUnavailable('jira_setup_destination_changed')
    }
    return reply.result
  }

  private outcome(reply: RpcResponse): JiraSetupOutcome {
    if (reply.ok) {
      return reply._meta?.runtimeId === this.runtimeId && connected.safeParse(reply.result).success
        ? { kind: 'connected' }
        : { kind: 'unknown' }
    }
    if (refused.safeParse(reply.error.data).success) {
      if (reply._meta?.runtimeId === this.runtimeId) {
        return { kind: 'not-dispatched', reason: reply.error.code }
      }
      if (this.stamp && !reply._meta && reply.error.code === 'jira_setup_destination_changed') {
        return nothingSent(reply.error.code)
      }
    }
    return { kind: 'unknown' }
  }
}

function nothingSent(reason: string): JiraSetupOutcome {
  return { kind: 'nothing-sent', reason }
}
