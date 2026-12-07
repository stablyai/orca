import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  ExpectedRuntimeSourceSchema,
  type ExpectedRuntimeSource
} from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  JiraSetupDestination,
  JiraSetupEvidence,
  JiraSetupOpen,
  JiraSetupPrepare
} from '../../../../shared/work-items/jira-mobile-setup'
import { RECIPE_VM_REFUSAL_CODES } from '../../../../shared/remote-runtime/recipe-vm-wake'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import type { RelayedPhone } from '../../mobile-desktop-relay/mobile-desktop-relay-link'
import type { MobileDesktopRelay } from '../../mobile-desktop-relay/mobile-desktop-relay'
import type { JiraRelayTarget } from '../../mobile-desktop-relay/relay-jira-setup'
import { getPublishedHostDescriptor } from '../../hosts/platform-probe/host-descriptor'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { errorResponse, successResponse } from '../responses/rpc-response'
import type { RpcRequest, RpcResponse } from '../core'
import {
  JiraSetupOwner,
  JiraSetupRefusal,
  JIRA_SETUP_LEASE_MS,
  jiraDestinationChanged,
  readJiraSetupSelector
} from './jira-setup-owner'

const setupParams = lazyZodSchema(() =>
  z.discriminatedUnion('phase', [
    z.strictObject({ phase: z.literal('open') }),
    z.strictObject({
      phase: z.literal('prepare'),
      flowId: z.string().uuid(),
      source: ExpectedRuntimeSourceSchema
    })
  ])
)
const connectSucceeded = lazyZodSchema(() =>
  z.object({
    ok: z.literal(true),
    result: z.object({ ok: z.literal(true) })
  })
)

type FirstHop = {
  phone: RelayedPhone
  current: () => boolean
  relay: MobileDesktopRelay | null
}
type Selection = NonNullable<ReturnType<typeof readJiraSetupSelector>>
type Flow = {
  id: string
  selection: Selection
  opening: JiraSetupDestination | null
  relay?: JiraRelayTarget
  owner?: JiraSetupOwner
  lease?: { id: string; deadline: number }
  consumed?: true
}

function sameSource(actual: ExpectedRuntimeSource | null, expected: ExpectedRuntimeSource) {
  return actual?.runtimeId === expected.runtimeId && actual.sourceId === expected.sourceId
}

export class RuntimeRpcJiraMobileSetup {
  private readonly flows = new Map<string, Flow>()

  constructor(
    private readonly runtime: Pick<
      OrcaRuntimeService,
      'requireStore' | 'getRuntimeId' | 'readMachineName' | 'machineNameReady'
    >
  ) {}

  close(connectionId: string): void {
    this.flows.get(connectionId)?.owner?.retire()
    this.flows.delete(connectionId)
  }

  failure(
    request: RpcRequest,
    failure: unknown,
    jiraSetup: JiraSetupEvidence['jiraSetup'] = 'not-dispatched'
  ): RpcResponse {
    if (failure instanceof JiraSetupRefusal && jiraSetup === 'not-dispatched') {
      return errorResponse(request.id, this.meta(), failure.code, failure.message, { jiraSetup })
    }
    if (
      failure instanceof RemoteRuntimeClientError &&
      jiraSetup === 'not-dispatched' &&
      RECIPE_VM_REFUSAL_CODES.some((code) => code === failure.code)
    ) {
      return errorResponse(request.id, this.meta(), failure.code, failure.message, { jiraSetup })
    }
    return jiraSetup === 'not-dispatched'
      ? errorResponse(
          request.id,
          this.meta(),
          'jira_setup_unavailable',
          'Could not verify the Jira setup destination.',
          { jiraSetup }
        )
      : errorResponse(
          request.id,
          this.meta(),
          'jira_setup_delivery_unknown',
          'Could not confirm Jira setup.',
          { jiraSetup }
        )
  }

  async setup(request: RpcRequest, hop: FirstHop): Promise<RpcResponse> {
    const params = setupParams.safeParse(request.params)
    if (!params.success || request.executionHost !== undefined) {
      return this.failure(
        request,
        new JiraSetupRefusal('bad_request', 'Invalid Jira setup request.')
      )
    }
    const connection = hop.phone.connectionId
    const phase = params.data
    try {
      const selection = this.selection()
      if (!selection || !hop.current()) {
        throw jiraDestinationChanged()
      }
      let flow = this.flows.get(connection)
      if (phase.phase === 'open') {
        this.close(connection)
        flow = { id: randomUUID(), selection, opening: null }
        this.flows.set(connection, flow)
      } else if (
        !flow?.opening ||
        flow.consumed ||
        phase.flowId !== flow.id ||
        !sameSource(flow.opening.source, phase.source)
      ) {
        throw jiraDestinationChanged()
      }
      const active = flow
      active.owner?.retire()
      delete active.lease
      const owner: JiraSetupOwner = new JiraSetupOwner(
        () => this.current(hop, active) && active.owner === owner
      )
      active.owner = owner
      try {
        owner.remaining()
        const destination = await this.confirm(hop, active, owner)
        owner.remaining()
        if (phase.phase === 'open') {
          active.opening = destination
          const result: JiraSetupOpen = { ...destination, flowId: active.id }
          return successResponse(request.id, this.meta(), result)
        }
        if (!sameSource(active.opening?.source ?? null, destination.source)) {
          throw jiraDestinationChanged()
        }
        const result: JiraSetupPrepare = { lease: randomUUID() }
        active.lease = { id: result.lease, deadline: performance.now() + JIRA_SETUP_LEASE_MS }
        return successResponse(request.id, this.meta(), result)
      } finally {
        if (active.owner === owner) {
          delete active.owner
        }
        owner.retire()
      }
    } catch (error) {
      return this.failure(request, error)
    }
  }

  commit(request: RpcRequest, hop: FirstHop) {
    const flow = this.flows.get(hop.phone.connectionId)
    const lease = flow?.lease
    if (!request.jiraSetupLease) {
      throw new JiraSetupRefusal(
        'jira_setup_update_needed',
        'Update Orca on this phone to connect Jira.'
      )
    }
    if (!flow?.opening || !lease || lease.id !== request.jiraSetupLease) {
      return null
    }
    const { opening } = flow
    delete flow.lease
    flow.consumed = true
    const { executionHost } = request
    const source = ExpectedRuntimeSourceSchema.safeParse(request.expectedRuntimeSource)
    const admit = () =>
      this.current(hop, flow) &&
      performance.now() < lease.deadline &&
      executionHost === opening.executionHost &&
      source.success &&
      sameSource(opening.source, source.data) &&
      (flow.relay !== undefined || sameSource(this.localSource(), opening.source))
    if (!admit()) {
      throw jiraDestinationChanged()
    }
    return { admit, relay: flow.relay }
  }

  finish(request: RpcRequest, result: 'connected' | 'refused' | 'unknown'): RpcResponse {
    if (result === 'connected') {
      return successResponse(request.id, this.meta(), { ok: true })
    }
    return this.failure(
      request,
      undefined,
      result === 'refused' ? 'not-dispatched' : 'delivery-unknown'
    )
  }

  finishLocal(request: RpcRequest, frame: string, invoked: boolean): RpcResponse {
    if (!invoked) {
      return this.failure(request, jiraDestinationChanged())
    }
    try {
      if (connectSucceeded.safeParse(JSON.parse(frame)).success) {
        return this.finish(request, 'connected')
      }
    } catch {
      // A reply that cannot prove success leaves the write unresolved.
    }
    return this.finish(request, 'unknown')
  }

  private selection() {
    return readJiraSetupSelector(this.runtime.requireStore())
  }

  private current(hop: FirstHop, flow: Flow): boolean {
    if (!hop.current() || this.flows.get(hop.phone.connectionId) !== flow) {
      return false
    }
    try {
      const selected = this.selection()
      return selected?.tag === flow.selection.tag && selected.epoch === flow.selection.epoch
    } catch {
      return false
    }
  }

  private localSource(): ExpectedRuntimeSource | null {
    const runtimeId = this.runtime.getRuntimeId()
    const sourceId = getPublishedHostDescriptor(runtimeId)?.installationId
    return sourceId ? { runtimeId, sourceId } : null
  }

  private async confirm(
    hop: FirstHop,
    flow: Flow,
    owner: JiraSetupOwner
  ): Promise<JiraSetupDestination> {
    const selected = parseExecutionHostId(flow.selection.tag)
    if (selected?.kind === 'local') {
      // Same bounded wait status uses, so the label is the name status publishes: the configured
      // name, else the detected one. The phone names an empty label itself, in its own language.
      await owner.wait(() => this.runtime.machineNameReady())
      const source = this.localSource()
      if (!source) {
        throw jiraDestinationChanged()
      }
      return { executionHost: selected.id, source, label: this.runtime.readMachineName() }
    }
    if (selected?.kind !== 'runtime' || !hop.relay) {
      throw new JiraSetupRefusal(
        'jira_setup_no_relay',
        'This computer cannot reach the selected server.'
      )
    }
    const target = await hop.relay.confirmJiraTarget(
      hop.phone,
      selected.environmentId,
      owner,
      flow.relay
    )
    owner.remaining()
    flow.relay = target
    return { executionHost: selected.id, source: target.source, label: target.label }
  }

  runtimeId(): string {
    return this.runtime.getRuntimeId()
  }

  executorRefusal(request: RpcRequest): RpcResponse {
    return errorResponse(
      request.id,
      this.meta(),
      'jira_setup_failed',
      'Could not confirm Jira setup on the server.'
    )
  }

  private meta() {
    return { runtimeId: this.runtime.getRuntimeId() }
  }
}
