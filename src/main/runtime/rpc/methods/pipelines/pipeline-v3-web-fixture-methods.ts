import type * as z from 'zod'
import {
  PIPELINE_WEB_FIXTURE_METHODS,
  PipelineWebFixtureEnvelope,
  PipelineWebFixtureReadResult,
  PipelineWebFixtureReportParams,
  PipelineWebFixtureRunParams,
  PipelineWebFixtureRunResult,
  PipelineWebFixtureScope
} from '../../../../../shared/rpc-contract/pipeline-v3-web-fixture-params'
import {
  PIPELINE_WEB_FIXTURE_PREREQUISITES,
  PIPELINE_WEB_FIXTURE_VERSION,
  type PipelineWebFixtureReport
} from '../../../../../shared/pipelines/v3/pipeline-web-fixture'
import type { OperationPin } from '../../../../../shared/pipelines/v3/pipeline-operation-manifest'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import {
  getPublishedHostDescriptor,
  readExistingHostInstallationId
} from '../../../hosts/platform-probe/host-descriptor'
import type { PipelineWebFixtureScope as FixtureScope } from '../../../pipelines/v3/pipeline-web-fixture-authority'
import { pipelineResourceWorkspaceLookup } from '../../../pipelines/v3/pipeline-resource-workspaces'
import { defineMethod, type RpcContext } from '../../core'

export type PipelineWebFixtureRpcPort = {
  available(scope: FixtureScope): Promise<OperationPin | undefined>
  run(
    scope: FixtureScope,
    request: PipelineWebFixtureRunParams
  ): Promise<z.infer<typeof PipelineWebFixtureRunResult>>
  report(scope: FixtureScope, runId: string): Promise<PipelineWebFixtureReport | undefined>
}

async function resolveFixtureScope(
  ctx: RpcContext,
  input: z.infer<typeof PipelineWebFixtureScope>
): Promise<FixtureScope> {
  ctx.assertCurrentAuthorization?.()
  const runtimeId = ctx.runtime.getRuntimeId()
  const hostId =
    getPublishedHostDescriptor(runtimeId)?.installationId ??
    (await readExistingHostInstallationId(getAppEnvironment().getPath('userData')))
  if (!hostId || hostId !== input.expectedHostId) {
    throw new Error('pipeline_host_identity_changed')
  }
  const workspace = await pipelineResourceWorkspaceLookup(ctx.runtime)(input.workspaceId)
  if (
    !workspace ||
    workspace.instanceId !== input.expectedInstanceId ||
    workspace.projectId !== input.projectId
  ) {
    throw new Error('pipeline_workspace_instance_changed')
  }
  ctx.assertCurrentAuthorization?.()
  return { workspace, hostId, runtimeId }
}

export function pipelineWebFixtureMethods(
  decodeCanonicalJson: (text: string) => unknown,
  resolvePort: (ctx: RpcContext) => PipelineWebFixtureRpcPort
) {
  return [
    defineMethod({
      name: PIPELINE_WEB_FIXTURE_METHODS.describe,
      permission: 'host-admin',
      params: PipelineWebFixtureEnvelope,
      handler: async ({ jsonText }, ctx) => {
        const scope = await resolveFixtureScope(
          ctx,
          PipelineWebFixtureScope.parse(decodeCanonicalJson(jsonText))
        )
        const operation =
          scope.workspace.hostId === 'local' && process.platform !== 'win32'
            ? await resolvePort(ctx).available(scope)
            : undefined
        ctx.assertCurrentAuthorization?.()
        return {
          apiVersion: 3 as const,
          recipeVersion: PIPELINE_WEB_FIXTURE_VERSION,
          hostId: scope.hostId,
          runtimeId: scope.runtimeId,
          ...(operation && { operation }),
          prerequisites: [...PIPELINE_WEB_FIXTURE_PREREQUISITES],
          capabilities: [
            { adapter: 'web-app', support: operation ? 'supported' : 'unavailable' },
            { adapter: 'browser-extension', support: 'unavailable' },
            { adapter: 'native-mobile', support: 'unavailable' },
            { adapter: 'desktop', support: 'unavailable' }
          ]
        }
      }
    }),
    defineMethod({
      name: PIPELINE_WEB_FIXTURE_METHODS.run,
      permission: 'host-admin',
      params: PipelineWebFixtureEnvelope,
      handler: async ({ jsonText }, ctx) => {
        const input = PipelineWebFixtureRunParams.parse(decodeCanonicalJson(jsonText))
        const scope = await resolveFixtureScope(ctx, input)
        if (scope.workspace.hostId !== 'local' || process.platform === 'win32') {
          return PipelineWebFixtureRunResult.parse({
            type: 'refused',
            outcome: {
              outcome: 'untested',
              status: 'unsupported',
              reason: 'pipeline_fixture_placement_unsupported'
            }
          })
        }
        const result = await resolvePort(ctx).run(scope, input)
        ctx.assertCurrentAuthorization?.()
        return PipelineWebFixtureRunResult.parse(result)
      }
    }),
    defineMethod({
      name: PIPELINE_WEB_FIXTURE_METHODS.report,
      permission: 'host-admin',
      params: PipelineWebFixtureEnvelope,
      handler: async ({ jsonText }, ctx) => {
        const input = PipelineWebFixtureReportParams.parse(decodeCanonicalJson(jsonText))
        const scope = await resolveFixtureScope(ctx, input)
        const report = await resolvePort(ctx).report(scope, input.runId)
        ctx.assertCurrentAuthorization?.()
        return PipelineWebFixtureReadResult.parse({ report: report ?? null })
      }
    })
  ] as const
}
