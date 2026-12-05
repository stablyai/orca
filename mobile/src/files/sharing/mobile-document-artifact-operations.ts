import { cloudOperation } from '../../transport/rpc/rpc-cloud-operation-schema'
import * as z from 'zod'
import { WriteRequest } from '../../../../src/shared/rpc-contract/artifacts/artifacts-params'
import {
  ARTIFACT_CLI_REQUEST_TIMEOUT_MS,
  type ArtifactWriteRequest
} from '../../../../src/shared/artifacts/artifacts'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'

const Link = z.looseObject({ shareUrl: z.url({ protocol: /^https?$/ }) })

const lookup = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'artifacts.getPublishedLink',
    method: 'artifacts.getPublishedLink',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('published-artifact-link', cloudOperation(Link.nullable()))
  })
)
const publish = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'artifacts.publish',
    method: 'artifacts.publish',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('published-artifact', cloudOperation(z.looseObject({ item: Link })))
  })
)
export class MobileArtifactAccountError extends Error {
  constructor(
    readonly status: 'unconfigured' | 'reconnect-required',
    message?: string
  ) {
    super(message)
  }
}
function cloudValue<T>(
  result:
    | { status: 'ok'; value: T }
    | { status: 'unconfigured'; message?: string }
    | { status: 'reconnect-required' }
): T {
  if (result.status === 'unconfigured') {
    throw new MobileArtifactAccountError(result.status, result.message)
  }
  if (result.status === 'reconnect-required') {
    throw new MobileArtifactAccountError(result.status)
  }
  return result.value
}
export async function readMobileArtifactLink(
  client: UnvalidatedRpcRequestPort,
  sourceKey: string
): Promise<string | null> {
  return (
    cloudValue(
      lookup.interpret(await lookup.request(client, { sourceKey }, { failWhenDisconnected: true }))
    )?.shareUrl ?? null
  )
}
export async function publishMobileDocumentArtifact(
  client: UnvalidatedRpcRequestPort,
  request: ArtifactWriteRequest
): Promise<string> {
  const checked = WriteRequest.parse(request)
  return cloudValue(
    publish.interpret(
      await publish.request(client, checked, {
        failWhenDisconnected: true,
        timeoutMs: ARTIFACT_CLI_REQUEST_TIMEOUT_MS
      })
    )
  ).item.shareUrl
}
