import type { Translate } from '@/i18n/use-translate'
import type { IntegrationHostWritePin } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { HostOwnedIntegration } from '../../../../../shared/settings/host-owned-integrations'
import type { HostIntegrationReadBus } from './host-integration-connection-bus'

export type HostIntegrationConnection<Status, ConnectArg, ConnectResult, TestArg, DisconnectArg> = {
  /** Changes when the picked host does; state made for one host must not outlive it. */
  hostKey: string
  hostLabel: string
  /** The saved server's name, for the scope row; null for this computer. */
  serverName: string | null
  remote: boolean
  status: Status
  checking: boolean
  /** Set when the host gave no answer; this computer's access never stands in for it. */
  unreachableNote: string | null
  /** Why access cannot be changed or tested on this host from here, or null when it can. */
  writeBlockedNote: string | null
  recheck: (options?: { supersedePending: boolean }) => void
  /** A read or change of this host is out; Re-check is off until it answers. */
  rechecking: boolean
  connect: (arg: ConnectArg) => Promise<ConnectResult>
  test: (arg: TestArg) => Promise<ConnectResult>
  disconnect: (arg: DisconnectArg) => Promise<void>
}

type PinnedCall<Arg, Result> = (
  target: RuntimeClientTarget,
  arg: Arg,
  pin?: IntegrationHostWritePin
) => Promise<Result>

export type HostIntegrationAdapter<
  Status,
  ConnectArg,
  ConnectResult extends { ok: boolean },
  TestArg,
  DisconnectArg
> = {
  integration?: HostOwnedIntegration
  refreshOnReconnect?: boolean
  readBus?: HostIntegrationReadBus<Status>
  notConnected: Status
  readStatus: (
    target: RuntimeClientTarget,
    leaving: AbortSignal,
    fresh?: boolean
  ) => Promise<Status>
  connect: PinnedCall<ConnectArg, ConnectResult>
  test: PinnedCall<TestArg, ConnectResult>
  disconnect: PinnedCall<DisconnectArg, void>
  afterConnect: (result: ConnectResult, status: Status) => Status
  rereadAfterConnect?: (result: ConnectResult) => boolean
  afterTest: (result: ConnectResult, arg: TestArg, status: Status) => Status
  afterDisconnect: (arg: DisconnectArg, status: Status) => Status
  rereadAfterDisconnect?: (arg: DisconnectArg, status: Status) => boolean
  failedResult: (error: string) => ConnectResult
  updateHostToChange: (t: Translate, host: string) => string
  hostUnreachable: (t: Translate, host: string) => string
}
