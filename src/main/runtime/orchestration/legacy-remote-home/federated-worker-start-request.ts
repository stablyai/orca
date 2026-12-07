import type { OrchestrationEntryCaller } from '../addressing/orchestration-caller-identity'
import type { RpcCallerScope } from '../../rpc/callers/rpc-caller-scope'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { WorkerStartInput } from '../../rpc/methods/orchestration/worker/start/worker-start-input'
import type { WorkerStartMutation } from '../../rpc/methods/orchestration/worker/start/worker-start-mutation'
import { federatedAttachParent } from './federated-worker-child-parent'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY
} from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { orchestrationMigrationData } from '../../../../shared/orchestration/orchestration-rpc-contract'
import { OrchestrationError } from '../orchestration-error'
import {
  assertServerSupportsWorkerReadOnly,
  serverHasWorkerReadOnlyCapability
} from '../workers/readonly/worker-readonly-orchestration'

export function assertFederatedWorkerServerCapabilities(
  serverName: string,
  capabilities: readonly string[] | undefined,
  readonly?: boolean
): void {
  if (!capabilities?.includes(ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY)) {
    throw new OrchestrationError(
      'orchestration_migration_required',
      `Connected server ${serverName} does not support the current orchestration contract. No effects were applied.`,
      orchestrationMigrationData('runtime_capability_missing')
    )
  }
  if (!capabilities?.includes(ORCHESTRATION_FEDERATION_RUNTIME_CAPABILITY)) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Connected server ${serverName} does not support orchestration federation.`
    )
  }
  if (readonly) {
    assertServerSupportsWorkerReadOnly(serverName, serverHasWorkerReadOnlyCapability(capabilities))
  }
}

export type FederatedWorkerStartRequest = {
  params: WorkerStartInput
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  /** Called only once preflight passes, so a refused start binds no new Run. */
  bindRunId: () => string
  task?: { id: string; spec: string; status: string }
  taskDeps: string[] | undefined
  orchestrationMutation?: WorkerStartMutation
  /** The coordinator's resolved session, when it is one; recorded as the Dispatch creator. */
  callerSession?: OrchestrationEntryCaller
  /** Who the call came from (`startingDispatchCreator`): whose work this worker is. */
  callerScope?: RpcCallerScope
}

export function buildFederatedAttachStartParams(args: {
  runId: string
  dispatchId: string
  taskId: string
  taskSpec: string
  depth: number
  protocolVersion: 1 | 2 | 3
  createsWorktree: boolean
  worktree: string
  childParent: Parameters<typeof federatedAttachParent>[0]
  creationSetupSource: 'explicit_request' | 'orchestration_default'
  params: WorkerStartInput
  model: string | undefined
  effort: string | undefined
  readinessTimeoutMs: number
}) {
  const { params, createsWorktree } = args
  return {
    runId: args.runId,
    dispatchId: args.dispatchId,
    taskId: args.taskId,
    taskSpec: args.taskSpec,
    depth: args.depth,
    protocolVersion: args.protocolVersion,
    worktree: createsWorktree ? 'new-top-level' : args.worktree,
    ...federatedAttachParent(args.childParent),
    name: params.name,
    repo: params.repo,
    baseBranch: params.baseBranch,
    displayName: params.displayName,
    ...(params.displayName !== undefined ? { displayNameKind: 'user' as const } : {}),
    comment: params.comment,
    setup: createsWorktree ? params.setup : undefined,
    setupSource: createsWorktree ? args.creationSetupSource : undefined,
    terminal: params.terminal,
    agent: params.agent,
    model: args.model,
    effort: args.effort,
    timeoutMs: args.readinessTimeoutMs,
    devMode: params.devMode,
    ...(params.readonly ? { readonly: true } : {})
  }
}

export function buildFederatedStartOptions(args: {
  server: { environmentId: string; name: string }
  worktree: string
  params: WorkerStartInput
  requestedLaunch: unknown
  readinessTimeoutMs: number
  createsWorktree: boolean
  setupDecision: string
  creationSetupSource: string
}) {
  const { server, worktree, params, createsWorktree } = args
  return {
    on: server.environmentId,
    serverName: server.name,
    worktree,
    name: params.name ?? null,
    repo: params.repo ?? null,
    baseBranch: params.baseBranch ?? null,
    terminal: params.terminal ?? null,
    agent: params.agent ?? null,
    launch: args.requestedLaunch,
    timeoutMs: args.readinessTimeoutMs,
    setup: args.setupDecision,
    setupSource: createsWorktree ? args.creationSetupSource : 'existing_worktree',
    ...(params.readonly ? { readonly: true } : {})
  }
}

export function buildFederatedReadyReceiptPayload(args: {
  runId: string
  taskId: string
  dispatchId: string
  stage: string
  server: { environmentId: string; name: string }
  setup: unknown
  launch: unknown
  readonly: unknown
  timeoutMs: number
  effects: unknown[] | undefined
  residualResources: unknown[] | undefined
  warning: string | undefined
}) {
  return {
    runId: args.runId,
    taskId: args.taskId,
    dispatchId: args.dispatchId,
    state: 'ready' as const,
    stage: args.stage,
    server: { environmentId: args.server.environmentId, name: args.server.name },
    setup: args.setup,
    launch: args.launch,
    ...(args.readonly ? { readonly: args.readonly } : {}),
    timeoutMs: args.timeoutMs,
    effects: args.effects ?? [],
    residualResources: args.residualResources ?? [],
    ...(args.warning ? { warning: args.warning } : {})
  }
}
