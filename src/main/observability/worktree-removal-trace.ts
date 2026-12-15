import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import type { RpcContext } from '../runtime/rpc/core'
import { hasActiveTraceSink, type ActiveSpan } from './tracer'
import type { WindowWriteAttribution } from './window-write-attribution'

export type WorktreeRemovalClient =
  | 'desktop'
  | 'local-cli'
  | 'paired-cli'
  | 'mobile'
  | 'web'
  | 'paired-computer'
  | 'plugin'
  | 'cleanup-runner'
  | 'unknown'

export type WorktreeRemovalAction = 'remove' | 'archive'

export type WorktreeRemovalOrigin = Readonly<{
  client: WorktreeRemovalClient
  deviceId?: string
  parentDeviceId?: string
  windowId?: string
  pluginId?: string
  runId?: string
}>

type RpcRemovalOriginContext = Pick<
  RpcContext,
  'caller' | 'pairedDeviceId' | 'pairedDeviceParentId' | 'callerScope' | 'windowKey' | 'plugin'
>

type RemovalOriginScope = {
  readonly origin: WorktreeRemovalOrigin
  active: boolean
}

const KNOWN_CLIENTS: ReadonlySet<string> = new Set<WorktreeRemovalClient>([
  'desktop',
  'local-cli',
  'paired-cli',
  'mobile',
  'web',
  'paired-computer',
  'plugin',
  'cleanup-runner',
  'unknown'
])

const DIGEST_PATTERN = /^[0-9a-f]{16}$/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const removalOrigins = new AsyncLocalStorage<RemovalOriginScope>()

function hashRemovalIdentity(namespace: string, value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  if (!trimmed) {
    return undefined
  }
  return createHash('sha256')
    .update(namespace)
    .update('\0')
    .update(trimmed)
    .digest('hex')
    .slice(0, 16)
}

export function worktreeRemovalOriginFromWindowSender(
  sender: WindowWriteAttribution | null
): WorktreeRemovalOrigin | undefined {
  if (!hasActiveTraceSink()) {
    return undefined
  }
  if (!sender) {
    return { client: 'unknown' }
  }
  const windowId = hashRemovalIdentity('window', sender.windowKey)
  return {
    client: 'desktop',
    ...(windowId ? { windowId } : {})
  }
}

export function worktreeRemovalOriginFromRpcContext(
  context: RpcRemovalOriginContext
): WorktreeRemovalOrigin | undefined {
  if (!hasActiveTraceSink()) {
    return undefined
  }
  const verifiedDeviceId =
    context.pairedDeviceId?.trim() ||
    (context.caller?.kind === 'paired-device' ? context.caller.deviceId.trim() : '') ||
    undefined
  const deviceId = hashRemovalIdentity('device', verifiedDeviceId)
  const parentDeviceId = hashRemovalIdentity('device', context.pairedDeviceParentId)
  const windowId = hashRemovalIdentity('window', context.windowKey)
  const pluginId = hashRemovalIdentity('plugin', context.plugin?.key)

  let client: WorktreeRemovalClient
  if (context.plugin !== undefined) {
    client = 'plugin'
  } else if (context.callerScope?.kind === 'mobile') {
    client = 'mobile'
  } else if (context.callerScope?.kind === 'runtime-paired' && context.callerScope.browser) {
    client = 'web'
  } else if (
    context.caller?.kind === 'paired-device' ||
    verifiedDeviceId !== undefined ||
    context.callerScope?.kind === 'runtime-paired'
  ) {
    client =
      context.caller?.kind === 'paired-device' && context.caller.agent === true
        ? 'paired-cli'
        : 'paired-computer'
  } else if (context.caller?.kind === 'desktop') {
    client = 'desktop'
  } else if (context.caller?.kind === 'local-cli') {
    client = 'local-cli'
  } else {
    client = 'unknown'
  }

  return {
    client,
    ...(deviceId ? { deviceId } : {}),
    ...(parentDeviceId ? { parentDeviceId } : {}),
    ...(windowId ? { windowId } : {}),
    ...(pluginId ? { pluginId } : {})
  }
}

export function captureRpcWorktreeRemovalOrigin(
  context: RpcRemovalOriginContext
): <T>(run: () => Promise<T>) => Promise<T> {
  const origin = worktreeRemovalOriginFromRpcContext(context)
  return (run) => runWithWorktreeRemovalOrigin(origin, run)
}

export function runWithWorktreeRemovalOrigin<T>(
  origin: WorktreeRemovalOrigin | undefined,
  run: () => Promise<T>
): Promise<T> {
  if (!origin || !hasActiveTraceSink()) {
    return run()
  }
  const scope: RemovalOriginScope = { origin, active: true }
  return removalOrigins.run(scope, async () => {
    try {
      return await run()
    } finally {
      scope.active = false
    }
  })
}

export function getWorktreeRemovalOrigin(): WorktreeRemovalOrigin | undefined {
  const scope = removalOrigins.getStore()
  return scope?.active ? scope.origin : undefined
}

function setOriginIdentityAttributes(
  span: ActiveSpan,
  origin: WorktreeRemovalOrigin | undefined
): void {
  if (!origin) {
    return
  }
  if (origin.deviceId) {
    span.setAttribute('removal.device_id', origin.deviceId)
  }
  if (origin.parentDeviceId) {
    span.setAttribute('removal.parent_device_id', origin.parentDeviceId)
  }
  if (origin.windowId) {
    span.setAttribute('removal.window_id', origin.windowId)
  }
  if (origin.pluginId) {
    span.setAttribute('removal.plugin_id', origin.pluginId)
  }
  if (origin.runId) {
    span.setAttribute('removal.run_id', origin.runId)
  }
}

export function applyWorktreeRemovalSpanAttributes(
  span: ActiveSpan,
  origin: WorktreeRemovalOrigin | undefined,
  action: WorktreeRemovalAction
): void {
  span.setAttribute('removal.client', origin?.client ?? 'unknown')
  span.setAttribute('removal.action', action)
  setOriginIdentityAttributes(span, origin)
}

export function applyCurrentWorktreeRemovalSpanAttributes(
  span: ActiveSpan,
  action: WorktreeRemovalAction
): void {
  applyWorktreeRemovalSpanAttributes(span, getWorktreeRemovalOrigin(), action)
}

export function applyWorktreeRemovalReplaySpanAttributes(
  span: ActiveSpan,
  origin: WorktreeRemovalOrigin | undefined
): void {
  span.setAttribute('removal.client', 'replay')
  span.setAttribute('removal.original_client', origin?.client ?? 'unknown')
  setOriginIdentityAttributes(span, origin)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isWorktreeRemovalClient(value: unknown): value is WorktreeRemovalClient {
  return typeof value === 'string' && KNOWN_CLIENTS.has(value)
}

function isValidOptionalField(value: unknown, pattern: RegExp): value is string | undefined {
  return value === undefined || (typeof value === 'string' && pattern.test(value))
}

export function parseWorktreeRemovalOrigin(value: unknown): WorktreeRemovalOrigin | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  const { client, deviceId, parentDeviceId, windowId, pluginId, runId } = value
  if (!isWorktreeRemovalClient(client)) {
    return undefined
  }
  if (
    !isValidOptionalField(deviceId, DIGEST_PATTERN) ||
    !isValidOptionalField(parentDeviceId, DIGEST_PATTERN) ||
    !isValidOptionalField(windowId, DIGEST_PATTERN) ||
    !isValidOptionalField(pluginId, DIGEST_PATTERN) ||
    !isValidOptionalField(runId, UUID_PATTERN)
  ) {
    return undefined
  }
  return {
    client,
    ...(deviceId ? { deviceId } : {}),
    ...(parentDeviceId ? { parentDeviceId } : {}),
    ...(windowId ? { windowId } : {}),
    ...(pluginId ? { pluginId } : {}),
    ...(runId ? { runId } : {})
  }
}
