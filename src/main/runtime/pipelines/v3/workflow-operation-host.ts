import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { access, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { isAbsolute } from 'node:path'
import * as z from 'zod'
import {
  decodePipelineJson,
  digestPipelineJson,
  encodePipelineJson
} from '../../../../shared/pipelines/v3/canonical-json'
import {
  DataSchema,
  assertDataValue,
  assertObjectSchema,
  createDataSchemaValidator,
  dataSchemaAssignable
} from '../../../../shared/pipelines/v3/data-schema'
import {
  OperationDigest,
  type OperationDataCodec
} from '../../../../shared/pipelines/v3/pipeline-operation-manifest'
import { PipelineTargetSelector } from '../../../../shared/pipelines/v3/pipeline-v3-target'
import {
  PIPELINE_CONDITION_CAPABILITY,
  PIPELINE_CONDITION_EVALUATOR
} from '../../../../shared/pipelines/v3/pipeline-conditions'
import {
  WorkflowContractUnsupported,
  workflowId,
  type WorkflowCompilerProfile,
  type WorkflowEnvelope,
  type WorkflowManifestPin,
  type WorkflowOperationStage,
  type WorkflowPlan
} from '../../../../shared/pipelines/v3/workflow-contract'
import {
  NATIVE_WORKFLOW_PROFILE,
  workflowCompilerProfile
} from '../../../../shared/pipelines/v3/workflow-compiler'
import type { OperationAdapter } from './pipeline-operation-contract'
import { PipelineOperationRegistry } from './pipeline-operation-registry'
import { registerReportOperation } from './pipeline-report-operation'
import { operationWorkflowStages } from './workflow-operation-plan'
import {
  WORKFLOW_MIXED_PROFILE,
  isWorkflowMixedProfile,
  workflowMixedStages
} from '../../../../shared/pipelines/v3/workflow-mixed-profile'
import type { WorkflowTemplatePorts } from './workflow-templates'
import {
  isWorkflowCommandProfile,
  workflowCommandEntries
} from '../../../../shared/pipelines/v3/workflow-command-profile'
import { supportsWorkspaceCommandHost } from './workflow-command-process'

const Grant = lazyZodSchema(() => z.enum(['fixture.report.read', 'fixture.report.write']))
const HostConfig = lazyZodSchema(() =>
  z.strictObject({
    interpreter: z.strictObject({
      path: z.string().refine(isAbsolute),
      installationId: workflowId,
      sha256: OperationDigest
    }),
    projects: z.record(workflowId, z.array(Grant).max(2))
  })
)
export const workflowOperationCodec: OperationDataCodec = {
  encode: encodePipelineJson,
  decode: decodePipelineJson,
  validateSchema: (schema) => createDataSchemaValidator({})(DataSchema.parse(schema)),
  validateValue: (schema, value) =>
    assertDataValue(decodePipelineJson(encodePipelineJson(value)), DataSchema.parse(schema), {})
}

const operationProfile = {
  ...NATIVE_WORKFLOW_PROFILE,
  id: 'native-workflow-operations@1',
  pins: {
    ...NATIVE_WORKFLOW_PROFILE.pins,
    capabilities: { 'operation.argv': 1, 'resource.fencedWrite': 1 }
  }
}
const conditionalOperationProfile: WorkflowCompilerProfile = {
  ...operationProfile,
  id: 'native-workflow-operations-conditions@1',
  pins: {
    ...operationProfile.pins,
    conditionEvaluator: PIPELINE_CONDITION_EVALUATOR,
    capabilities: { ...operationProfile.pins.capabilities, [PIPELINE_CONDITION_CAPABILITY]: 1 }
  }
}
const manifestOnly: OperationAdapter = {
  targetIdempotency: true,
  supports: () => false,
  apply: async () => {
    throw new Error('pipeline_operation_target_unavailable')
  },
  observe: async () => undefined
}

function parseHostConfig(raw: string | undefined) {
  if (!raw || process.platform === 'win32') {
    return undefined
  }
  try {
    return HostConfig.parse(decodePipelineJson(raw))
  } catch {
    return undefined
  }
}

export function workflowOperationHost(raw: string | undefined, adapter = manifestOnly) {
  const config = parseHostConfig(raw)
  const entries = config
    ? (['read', 'write'] as const).map((kind) => {
        const { path, ...interpreter } = config.interpreter
        return registerReportOperation(workflowOperationCodec, adapter, kind, interpreter, path)
      })
    : []
  const registry = new PipelineOperationRegistry(workflowOperationCodec, entries)
  const body = {
    manifests: registry
      .snapshot()
      .map(({ body: { id, revision }, digest }) => ({ id, revision, digest }))
  }
  const snapshot = { body, digest: digestPipelineJson(body) }

  function authorized(projectId: string, grant: string): boolean {
    return Boolean(
      config &&
      Object.hasOwn(config.projects, projectId) &&
      config.projects[projectId].some((value) => value === grant)
    )
  }

  function resolve(
    projectId: string,
    pin: WorkflowManifestPin,
    at: 'preview' | 'admission' | 'resume'
  ) {
    if (
      !snapshot.body.manifests.some(
        (value) => encodePipelineJson(value) === encodePipelineJson(pin)
      )
    ) {
      throw new WorkflowContractUnsupported('operation.argv@1', at)
    }
    const operation = registry.resolve(pin)
    if (!authorized(projectId, operation.manifest.body.intent.grant)) {
      throw new Error('pipeline_operation_grant_denied')
    }
    return operation
  }

  return { registry, snapshot, authorized, resolve, available: entries.length > 0 }
}

function validateOperationSchemas(
  registry: PipelineOperationRegistry,
  stage: WorkflowOperationStage,
  pin: WorkflowManifestPin,
  plan: WorkflowPlan
) {
  const { body } = registry.stageManifest(pin, PipelineTargetSelector.parse(stage.target))
  const input = DataSchema.parse(body.input.schema)
  const result = assertObjectSchema(DataSchema.parse(body.result.schema), {})
  const properties = Object.fromEntries(
    Object.entries(body.export).map(([key, { key: source }]) => {
      const schema = result.properties[source]
      if (!schema || !result.required.has(source)) {
        throw new Error('pipeline_operation_export_schema_invalid')
      }
      return [key, schema]
    })
  )
  const output = DataSchema.parse({
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false
  })
  if (
    !dataSchemaAssignable(stage.inputSchema, input, plan.$defs) ||
    !dataSchemaAssignable(output, stage.outputSchema, plan.$defs)
  ) {
    throw new Error('pipeline_operation_schema_mismatch')
  }
}

export function workflowOperationTemplatePorts(
  readHostConfig: () => string | undefined = () => process.env.ORCA_PIPELINE_FIXTURE_CONFIG,
  installed: (path: string) => boolean = () => false
): WorkflowTemplatePorts & { validateRelease: (envelope: WorkflowEnvelope) => void } {
  return {
    profile: (id) => {
      const profile = [operationProfile, conditionalOperationProfile, WORKFLOW_MIXED_PROFILE].find(
        (value) => value.id === id
      )
      if (!profile) {
        return workflowCompilerProfile(id)
      }
      return parseHostConfig(readHostConfig())
        ? profile
        : { ...profile, pins: { ...profile.pins, conditionEvaluator: null, capabilities: {} } }
    },
    snapshot: () => workflowOperationHost(readHostConfig()).snapshot,
    extensions: {
      validateOperation: (stage, pin, plan, snapshot) => {
        const host = workflowOperationHost(readHostConfig())
        if (host.snapshot.digest !== snapshot.digest) {
          throw new Error('pipeline_registry_snapshot_unavailable')
        }
        validateOperationSchemas(host.registry, stage, pin, plan)
      }
    },
    validateRelease: (envelope) => {
      const { key, pins, plan } = envelope.body
      if (isWorkflowCommandProfile(pins)) {
        const commands = workflowCommandEntries(envelope.body, 'preview')
        if (!supportsWorkspaceCommandHost()) {
          throw new Error('pipeline_command_host_unsupported')
        }
        const unavailable = commands.find(
          ({ command }) => !installed(command.definition.program.path)
        )
        if (unavailable) {
          throw new Error(`pipeline_command_program_unavailable ${unavailable.operation.id}`)
        }
        return
      }
      if (!plan.stages.some(({ kind }) => kind === 'operation')) {
        return
      }
      const host = workflowOperationHost(readHostConfig())
      const stages = isWorkflowMixedProfile(pins)
        ? [workflowMixedStages(envelope.body, 'preview').operation]
        : operationWorkflowStages(envelope.body, 'preview').stages
      for (const stage of stages) {
        host.resolve(key.projectId, pins.operations[stage.id], 'preview')
      }
      const config = parseHostConfig(readHostConfig())
      if (!config || !installed(config.interpreter.path)) {
        throw new WorkflowContractUnsupported('operation.interpreter@1', 'preview')
      }
    }
  }
}

export function discoverWorkflowOperations(projectId: string, raw: string | undefined) {
  const host = workflowOperationHost(raw)
  const manifests = host.registry
    .snapshot()
    .filter(({ body }) => host.authorized(projectId, body.intent.grant))
  return manifests.length
    ? {
        profile: operationProfile,
        profiles: [
          operationProfile,
          conditionalOperationProfile,
          ...(host.authorized(projectId, 'fixture.report.write') ? [WORKFLOW_MIXED_PROFILE] : [])
        ],
        manifests
      }
    : undefined
}

export async function installedWorkflowOperationDiscovery(
  projectId: string,
  raw: string | undefined
) {
  const config = parseHostConfig(raw)
  if (!config) {
    return undefined
  }
  try {
    const { path } = config.interpreter
    if (!(await stat(path)).isFile()) {
      return undefined
    }
    await access(path, constants.X_OK)
  } catch {
    return undefined
  }
  return discoverWorkflowOperations(projectId, raw)
}
