import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import * as z from 'zod'
import type {
  OperationDataCodec,
  OperationExecutor,
  OperationManifest
} from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import type { OperationObservation } from '../../../../shared/pipelines/v3/pipeline-operation-receipts'
import {
  PIPELINE_WEB_FIXTURE,
  PIPELINE_WEB_FIXTURE_PROCESS_TIMEOUT_MS,
  PIPELINE_WEB_FIXTURE_VERSION,
  PipelineWebFixtureInput,
  PipelineWebFixtureResult
} from '../../../../shared/pipelines/v3/pipeline-web-fixture'
import type {
  OperationClaim,
  OperationIdentity,
  OperationJournalPort,
  RegisteredOperation
} from './pipeline-operation-contract'
import { operationSha256 } from './pipeline-operation-registry'
import type { PipelineResourceStorePort } from './pipeline-resource-store-port'
import type { PipelineWebFixtureInstallation } from './pipeline-web-fixture-host'

type Reports = Pick<PipelineResourceStorePort['reports'], 'write' | 'receipt'>

function schema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...body } = z.toJSONSchema(schema, {
    override: ({ jsonSchema }) => {
      if (jsonSchema.type === 'number' && Number.isSafeInteger(jsonSchema.const)) {
        jsonSchema.type = 'integer'
      }
    }
  })
  return body
}

function reportBoundToRequest(
  codec: OperationDataCodec,
  identity: OperationIdentity,
  result: PipelineWebFixtureResult
) {
  const { input, report } = result
  if (codec.encode(input) !== codec.encode(identity.request.inputs)) {
    return false
  }
  if (report.reason === 'passed' || report.reason === 'assertion_failed') {
    return Boolean(
      report.buildDigest &&
      report.buildDigest === report.observedBuildDigest &&
      report.buildDigest !== report.previousBuildDigest &&
      report.inputDigest &&
      report.folderInstanceId &&
      report.profileId &&
      report.target &&
      report.browser &&
      report.revision === 'current' &&
      report.observedRevision === report.revision &&
      report.viewport?.width === input.viewport.width &&
      report.viewport.height === input.viewport.height &&
      report.assertion &&
      (report.assertion.expected === report.assertion.actual) === (report.reason === 'passed')
    )
  }
  return !report.assertion
}

export function registerPipelineWebFixtureOperation(
  installation: PipelineWebFixtureInstallation,
  codec: OperationDataCodec,
  reports: Reports,
  journal: Pick<OperationJournalPort, 'read'>
): RegisteredOperation {
  if (Object.values(installation).some(({ path }) => !isAbsolute(path))) {
    throw new Error('pipeline_fixture_installation_unpinned')
  }
  const { node, runner, vite, playwright, chromium } = structuredClone(installation)
  const artifact = { path: 'web-fixture-runner.mjs', sha256: runner.sha256 }
  const executor: OperationExecutor = {
    kind: 'argv',
    platform: `${process.platform}-${process.arch}`,
    interpreter: { installationId: node.installationId, sha256: node.sha256 },
    artifact,
    argv: [
      { installedArtifact: artifact.path },
      ...[vite, playwright, chromium].flatMap(({ path, sha256 }) => [path, sha256])
    ],
    cwd: 'isolatedRunner',
    allowedEnv: {},
    credentialRefs: [],
    successExitCodes: [0],
    timeoutMs: PIPELINE_WEB_FIXTURE_PROCESS_TIMEOUT_MS,
    maxOutputBytes: 8192
  }
  const body: OperationManifest['body'] = {
    id: PIPELINE_WEB_FIXTURE,
    revision: PIPELINE_WEB_FIXTURE_VERSION,
    executor,
    input: { channel: 'stdin-json', schema: schema(PipelineWebFixtureInput) },
    result: { channel: 'stdout-json', schema: schema(PipelineWebFixtureResult) },
    intent: {
      kind: 'write',
      namespace: 'fixture.report',
      instanceKeyFromInput: 'reportId',
      adapter: 'webFixtureReport@1',
      grant: 'fixture.report.write'
    },
    requiredPostconditions: ['resultBoundToRequest', 'ownedReportReadback'],
    export: {
      input: { from: 'verifiedResult', key: 'input' },
      report: { from: 'verifiedResult', key: 'report' }
    },
    replay: { requiresTargetIdempotency: true },
    cleanup: {
      kind: 'separateOwnedEffect',
      adapter: 'webFixtureReport.cleanup@1',
      grant: 'fixture.report.cleanup'
    }
  }
  async function observation(
    identity: OperationIdentity,
    claim: OperationClaim,
    output: unknown,
    delivery: 'apply' | 'lookup'
  ): Promise<OperationObservation | undefined> {
    const result = PipelineWebFixtureResult.parse(output)
    if (!reportBoundToRequest(codec, identity, result)) {
      throw new Error('pipeline_fixture_result_unbound')
    }
    const reportDigest = operationSha256(codec.encode(result))
    const request = {
      key: identity.invocation.idempotencyKey,
      requestDigest: identity.payloadDigest,
      text: reportDigest
    }
    const observed = await (delivery === 'apply'
      ? reports.write(claim, request)
      : reports.receipt(claim, request))
    if (observed?.code !== 'applied') {
      return undefined
    }
    return {
      state: 'applied',
      observed: observed.observed,
      targetReceiptId: observed.receiptId,
      payloadDigest: observed.requestDigest,
      observedContentDigest: observed.contentDigest,
      postconditions: {
        resultBoundToRequest: true,
        ownedReportReadback: observed.contentDigest === operationSha256(reportDigest)
      }
    }
  }
  return {
    manifest: { body, digest: operationSha256(codec.encode(body)) },
    program: {
      installedInterpreter: async () => node.path,
      installedArtifact: () => readFile(runner.path)
    },
    adapter: {
      targetIdempotency: true,
      supports: (target) => process.platform !== 'win32' && target.hostId === 'local',
      async apply(identity, claim, output, signal) {
        signal?.throwIfAborted()
        const observed = await observation(identity, claim, output, 'apply')
        if (!observed) {
          throw new Error('pipeline_fixture_report_unconfirmed')
        }
        return observed
      },
      async observe(identity, claim) {
        const prior = await journal.read(identity.invocation.effectId)
        return prior?.execution?.result
          ? observation(identity, claim, prior.execution.result, 'lookup')
          : undefined
      }
    }
  }
}
