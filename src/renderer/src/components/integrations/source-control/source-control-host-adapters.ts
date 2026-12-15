import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  bitbucketConnect,
  bitbucketCredentialStatus,
  bitbucketDisconnect,
  BitbucketCredentialsHostOutdatedError
} from '@/runtime/source-control/bitbucket/runtime-bitbucket-credentials-client'
import type { PreflightStatus } from '../../../../../preload/api/preflight/preflight-api'
import type {
  BitbucketConnectArgs,
  BitbucketConnectResult,
  BitbucketConnectionStatus
} from '../../../../../shared/bitbucket/bitbucket-credentials'
import type { HostIntegrationAdapter } from '../task-trackers/use-host-integration-connection'

const failedResult = (error: string) => ({ ok: false as const, error })
const unusedWrite = async () => failedResult('Operation not supported')
const PREFLIGHT_TIMEOUT_MS = 15_000

export const PREFLIGHT_ADAPTER: HostIntegrationAdapter<
  PreflightStatus | null,
  never,
  { ok: false; error: string },
  never,
  never
> = {
  refreshOnReconnect: true,
  notConnected: null,
  readStatus: async (target, signal, fresh = false) =>
    target.kind === 'environment'
      ? callRuntimeRpc<PreflightStatus>(
          target,
          'preflight.check',
          { force: fresh },
          { signal, timeoutMs: PREFLIGHT_TIMEOUT_MS }
        )
      : window.api.preflight.check({ force: fresh }),
  connect: unusedWrite,
  test: unusedWrite,
  disconnect: async () => {},
  afterConnect: (_, status) => status,
  afterTest: (_, __, status) => status,
  afterDisconnect: (_, status) => status,
  failedResult,
  updateHostToChange: () => '',
  hostUnreachable: (t, host) =>
    t(
      'components.integrations.reviewProviders.hostUnreachable',
      "Couldn't read review provider status from {{host}}.",
      { host }
    )
}

export const BITBUCKET_ADAPTER: HostIntegrationAdapter<
  BitbucketConnectionStatus | BitbucketCredentialsHostOutdatedError | null,
  BitbucketConnectArgs,
  BitbucketConnectResult,
  never,
  void
> = {
  integration: 'bitbucket',
  refreshOnReconnect: true,
  notConnected: null,
  readStatus: async (target, signal) => {
    try {
      return await bitbucketCredentialStatus(target, signal)
    } catch (error) {
      if (error instanceof BitbucketCredentialsHostOutdatedError) {
        return error
      }
      throw error
    }
  },
  connect: bitbucketConnect,
  test: unusedWrite,
  disconnect: (target, _, pin) => bitbucketDisconnect(target, pin),
  afterConnect: (_, status) => status,
  rereadAfterConnect: (result) => result.ok,
  afterTest: (_, __, status) => status,
  afterDisconnect: (_, status) => status,
  rereadAfterDisconnect: () => true,
  failedResult,
  updateHostToChange: (t, host) =>
    t(
      'components.integrations.bitbucket.updateHostToChange',
      'Update Orca on {{host}} to change its Bitbucket credentials from here.',
      { host }
    ),
  hostUnreachable: (t, host) =>
    t(
      'components.integrations.bitbucket.hostUnreachable',
      "Couldn't read Bitbucket credentials from {{host}}.",
      { host }
    )
}
