import type {
  OperationDataCodec,
  OperationExecutor,
  OperationManifest
} from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import type { OperationObservation } from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import type { PipelineFixtureReports } from './pipeline-fixture-reports'
import type { PipelineResourceStorePort } from './pipeline-resource-store-port'
import type {
  OperationAdapter,
  OperationIdentity,
  RegisteredOperation
} from './pipeline-operation-contract'
import { operationSha256 } from './pipeline-operation-registry'

const PROGRAM = `import { readFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(0, 'utf8'))
process.stdout.write(JSON.stringify(input))
`

const reportId = { enum: ['r1', 'r2', 'r3'] }
const text = { type: 'string', minLength: 1, maxLength: 128 }
const inputSchema = (kind: 'read' | 'write') => ({
  type: 'object',
  properties: kind === 'read' ? { reportId } : { reportId, text },
  required: kind === 'read' ? ['reportId'] : ['reportId', 'text'],
  additionalProperties: false
})

export function registerReportOperation(
  codec: OperationDataCodec,
  adapter: OperationAdapter,
  kind: 'read' | 'write',
  interpreter: OperationExecutor['interpreter'],
  installedInterpreter: string
): RegisteredOperation {
  const writing = kind === 'write'
  const schema = inputSchema(kind)
  const body: OperationManifest['body'] = {
    id: writing ? 'fixture.write-report' : 'fixture.read-report',
    revision: 1,
    executor: {
      kind: 'argv',
      platform: `${process.platform}-${process.arch}`,
      interpreter,
      artifact: { path: 'prepare-report.mjs', sha256: operationSha256(PROGRAM) },
      argv: [{ installedArtifact: 'prepare-report.mjs' }],
      cwd: 'isolatedRunner',
      allowedEnv: {},
      credentialRefs: [],
      successExitCodes: [0],
      timeoutMs: 3000,
      maxOutputBytes: 1024
    },
    input: { channel: 'stdin-json', schema },
    result: { channel: 'stdout-json', schema },
    intent: {
      kind,
      namespace: 'fixture.report',
      instanceKeyFromInput: 'reportId',
      adapter: writing ? 'publishFixtureReport@1' : 'readFixtureReport@1',
      grant: writing ? 'fixture.report.write' : 'fixture.report.read'
    },
    requiredPostconditions: [
      'outputMatchesInput',
      writing ? 'ownedReportReadback' : 'pinnedReportReadback'
    ],
    export: { reportId: { from: 'verifiedResult', key: 'reportId' } },
    replay: { requiresTargetIdempotency: writing }
  }
  return {
    manifest: { body, digest: operationSha256(codec.encode(body)) },
    adapter,
    program: {
      installedInterpreter: async () => installedInterpreter,
      installedArtifact: async () => Buffer.from(PROGRAM)
    }
  }
}

type ReportWriteRequest = Parameters<PipelineFixtureReports['write']>[1]
type ReportWriteReceipt = Extract<ReturnType<PipelineFixtureReports['write']>, { code: 'applied' }>
export type PipelineReportStorePort = Pick<
  PipelineResourceStorePort['reports'],
  'write' | 'receipt' | 'observe'
>

function writeRequest(identity: OperationIdentity): ReportWriteRequest {
  const { text } = identity.request.inputs
  if (typeof text !== 'string') {
    throw new Error('operation_report_text_invalid')
  }
  return { key: identity.invocation.idempotencyKey, requestDigest: identity.payloadDigest, text }
}

function observeWrite(
  receipt: ReportWriteReceipt,
  request: ReportWriteRequest
): OperationObservation {
  return {
    state: 'applied',
    targetReceiptId: receipt.receiptId,
    payloadDigest: receipt.requestDigest,
    observed: receipt.observed,
    observedContentDigest: receipt.contentDigest,
    postconditions: {
      outputMatchesInput: true,
      ownedReportReadback: operationSha256(request.text) === receipt.contentDigest
    }
  }
}

export function pipelineReportOperationAdapter(
  codec: OperationDataCodec,
  store: PipelineReportStorePort,
  scope: { hostId: string; workspaceInstanceId: string }
): OperationAdapter {
  return {
    targetIdempotency: true,
    supports: (target) =>
      target.hostId === scope.hostId &&
      target.slot.workspaceInstanceId === scope.workspaceInstanceId,
    async apply(identity, claim, result, signal) {
      const { inputs, intent, targetPin } = identity.request
      const outputMatchesInput = codec.encode(inputs) === codec.encode(result)
      const observation: OperationObservation = {
        state: 'not_applied',
        targetReceiptId: operationSha256(
          codec.encode([identity.invocation.effectId, 'report-observation'])
        ),
        payloadDigest: identity.payloadDigest,
        observed: null,
        observedContentDigest: null,
        postconditions: { outputMatchesInput }
      }
      if (!outputMatchesInput) {
        return observation
      }
      if (signal?.aborted) {
        throw new Error('operation_effect_cancelled')
      }
      if (intent === 'read') {
        const current = await store.observe(targetPin)
        if (
          current.kind === 'existing' &&
          codec.encode(current) === codec.encode(targetPin.expected)
        ) {
          observation.observed = {
            instanceId: current.instanceId,
            incarnation: current.incarnation
          }
          observation.postconditions.pinnedReportReadback = true
        }
        return observation
      }
      const request = writeRequest(identity)
      const write = await store.write(claim, request)
      if (write.code !== 'applied') {
        throw new Error(write.code)
      }
      return observeWrite(write, request)
    },
    async observe(identity, claim) {
      if (identity.request.intent !== 'write') {
        return undefined
      }
      const request = writeRequest(identity)
      const prior = await store.receipt(claim, request)
      return prior?.code === 'applied' ? observeWrite(prior, request) : undefined
    }
  }
}
