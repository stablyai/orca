import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { CodexStructuredPermissionPolicy } from '../../../../shared/agent-launch/permissions/codex-permission-policy'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { CodexAppServerTimeoutError } from '../../app-server/codex-app-server-request-error'
import {
  analyzeCodexDefaultPermissionProfile,
  type CodexInstalledDerivedAsk
} from './codex-structured-permission-profile'
import {
  isCodexConfigReadUnsupportedError,
  type CodexOpenedPermissionReceipt,
  type CodexTurnPreparedPermission
} from './codex-structured-permission-protocol'
import type { CodexSandboxPolicy } from './codex-structured-sandbox-policy'

export type { CodexTurnPreparedPermission }

const CONFIG_READ_TIMEOUT_MS = 2_000

function askProfileRefusal(profileId: string, reason: string): Error {
  return new Error(
    `Codex permission profile "${profileId}" cannot be enforced read-only in Ask mode (${reason}); switch to Own mode or use a read-only permission profile.`
  )
}

export async function withCodexPermissionProfile<
  T extends {
    cwd: string
    readOnly?: unknown
    permissionPolicy?: CodexStructuredPermissionPolicy
    threadConfig?: Record<string, unknown>
  }
>(
  connection: Pick<CodexAppServerConnection, 'request'>,
  launch: T,
  preflightConfigRead?: { value?: unknown; error?: unknown; attempted: boolean }
): Promise<
  T & {
    permissionProfile?: string
    installedDerivedAsk?: CodexInstalledDerivedAsk
    omitSandboxOnOpen?: boolean
  }
> {
  if (
    launch.readOnly ||
    !launch.permissionPolicy ||
    launch.permissionPolicy.sandbox === 'danger-full-access'
  ) {
    return launch
  }
  const isAuto = launch.permissionPolicy.sandbox === 'workspace-write'
  let configResult: { status: 'ok'; rawConfig: unknown } | { status: 'unsupported' | 'timeout' }
  if (preflightConfigRead?.attempted) {
    const err = preflightConfigRead.error
    if (err === undefined) {
      configResult = { status: 'ok', rawConfig: preflightConfigRead.value }
    } else if (isCodexConfigReadUnsupportedError(err)) {
      configResult = { status: 'unsupported' }
    } else if (isAuto && err instanceof CodexAppServerTimeoutError) {
      configResult = { status: 'timeout' }
    } else {
      throw err
    }
  } else {
    configResult = await readConfigStrict(connection, launch.cwd, isAuto)
  }
  if (configResult.status !== 'ok') {
    return configResult.status === 'timeout' ? { ...launch, omitSandboxOnOpen: true } : launch
  }
  const analysis = analyzeCodexDefaultPermissionProfile(configResult.rawConfig)
  if (!analysis) {
    return launch
  }
  if (analysis.askPolicy.kind === 'derived') {
    const { profileId, configKey, configValue, signature } = analysis.askPolicy
    return {
      ...launch,
      permissionProfile:
        launch.permissionPolicy.sandbox === 'workspace-write' ? analysis.id : profileId,
      threadConfig: { ...launch.threadConfig, [configKey]: configValue },
      installedDerivedAsk: { id: profileId, configKey, signature }
    }
  }
  if (launch.permissionPolicy.sandbox === 'workspace-write') {
    return { ...launch, permissionProfile: analysis.id }
  }
  throw askProfileRefusal(analysis.askPolicy.profileId, analysis.askPolicy.reason)
}

export function codexSessionPermissionsState(
  permissionMode: AgentChatPermissionChoice | undefined,
  launch: {
    cwd: string
    readOnly?: unknown
    visuals?: { folder: string } | null
    visualsDegraded?: boolean
    omitSandboxOnOpen?: boolean
  },
  opened: CodexOpenedPermissionReceipt & { sandbox?: CodexSandboxPolicy }
) {
  const launchSandboxIntact = !(
    launch.omitSandboxOnOpen &&
    !opened.permissionProfile &&
    opened.sandbox?.type !== 'workspaceWrite'
  )
  return {
    acquiredMode: permissionMode ?? ('ask' as const),
    ...(launch.readOnly ? { readOnly: true as const } : {}),
    ...(opened.sandbox ? { acquiredSandbox: opened.sandbox } : {}),
    ...(opened.permissionProfile ? { acquiredPermissionProfile: opened.permissionProfile } : {}),
    ...(opened.supportsPermissionProfiles !== undefined
      ? { supportsPermissionProfiles: opened.supportsPermissionProfiles }
      : {}),
    ...(opened.installedDerivedAsk ? { installedDerivedAsk: opened.installedDerivedAsk } : {}),
    ...(opened.preserveThreadPermissionOnAuto
      ? { preserveThreadPermissionOnAuto: true as const }
      : {}),
    ...(opened.permissionProfile && opened.sandbox
      ? { observedProfileSandboxes: new Map([[opened.permissionProfile, opened.sandbox]]) }
      : {}),
    launchSandboxIntact,
    cwd: launch.cwd,
    ...(launch.visuals && !launch.visualsDegraded ? { visualsFolder: launch.visuals.folder } : {})
  }
}

const configuration = lazyZodSchema(() =>
  z.object({
    config: z.object({
      sandbox_workspace_write: z
        .object({
          writable_roots: z.array(z.string()).default([]),
          network_access: z.boolean().default(false),
          exclude_tmpdir_env_var: z.boolean().default(false),
          exclude_slash_tmp: z.boolean().default(false)
        })
        .nullish()
    })
  })
)
const requirements = lazyZodSchema(() =>
  z.object({ requirements: z.record(z.string(), z.unknown()).nullable() })
)

async function readConfigStrict(
  connection: Pick<CodexAppServerConnection, 'request'>,
  cwd: string,
  tolerateTimeout = false
): Promise<{ status: 'ok'; rawConfig: unknown } | { status: 'unsupported' | 'timeout' }> {
  try {
    const rawConfig = await connection.request(
      'config/read',
      { cwd },
      { timeoutMs: CONFIG_READ_TIMEOUT_MS }
    )
    return { status: 'ok', rawConfig }
  } catch (error) {
    if (isCodexConfigReadUnsupportedError(error)) {
      return { status: 'unsupported' }
    }
    if (tolerateTimeout && error instanceof CodexAppServerTimeoutError) {
      return { status: 'timeout' }
    }
    throw error
  }
}

/** Only the legacy path with observable inputs is projected; managed/backend compilation stays Codex's. */
export async function readCodexAutoSandbox(
  connection: Pick<CodexAppServerConnection, 'request'>,
  input: {
    cwd: string
    visualsFolder?: string
    supportsPermissionProfiles?: boolean
    observedProfileSandboxes?: ReadonlyMap<string, CodexSandboxPolicy>
  },
  platform: NodeJS.Platform = process.platform
): Promise<CodexTurnPreparedPermission | undefined> {
  const [configResult, rawRequirements] = await Promise.all([
    readConfigStrict(connection, input.cwd, true),
    connection
      .request('configRequirements/read', {}, { timeoutMs: CONFIG_READ_TIMEOUT_MS })
      .catch(() => null)
  ])
  if (configResult.status !== 'ok' || rawRequirements === null) {
    return undefined
  }
  const parsedConfig = configuration.safeParse(configResult.rawConfig)
  const parsedRequirements = requirements.safeParse(rawRequirements)
  if (!parsedConfig.success || !parsedRequirements.success) {
    return undefined
  }
  if (parsedRequirements.data.requirements !== null) {
    return undefined
  }
  const analysis = analyzeCodexDefaultPermissionProfile(configResult.rawConfig)
  if (analysis) {
    if (input.supportsPermissionProfiles === true) {
      const observed = input.observedProfileSandboxes?.get(analysis.id)
      const reportedSandbox =
        observed ??
        (analysis.kind === 'read-only'
          ? 'read-only'
          : analysis.kind === 'workspace-write'
            ? 'workspace-write'
            : undefined)
      return {
        kind: 'profile',
        permissions: analysis.id,
        ...(reportedSandbox !== undefined ? { reportedSandbox } : {})
      }
    }
    if (input.supportsPermissionProfiles === undefined) {
      return undefined
    }
  }
  if (platform === 'win32') {
    return undefined
  }
  const workspace = parsedConfig.data.config.sandbox_workspace_write
  return {
    kind: 'sandbox',
    sandboxPolicy: {
      type: 'workspaceWrite',
      writableRoots: [
        ...new Set([
          ...(workspace?.writable_roots ?? []),
          ...(input.visualsFolder ? [input.visualsFolder] : [])
        ])
      ],
      networkAccess: workspace?.network_access ?? false,
      excludeTmpdirEnvVar: workspace?.exclude_tmpdir_env_var ?? false,
      excludeSlashTmp: workspace?.exclude_slash_tmp ?? false
    }
  }
}

export async function readCodexAskPermission(
  connection: Pick<CodexAppServerConnection, 'request'>,
  input: {
    cwd: string
    acquiredMode?: AgentChatPermissionChoice
    acquiredPermissionProfile?: string
    supportsPermissionProfiles?: boolean
    installedDerivedAsk?: CodexInstalledDerivedAsk
    observedProfileSandboxes?: ReadonlyMap<string, CodexSandboxPolicy>
    launchSandboxIntact?: boolean
  },
  mode: AgentChatPermissionChoice = 'ask'
): Promise<CodexTurnPreparedPermission | undefined> {
  const configResult = await readConfigStrict(connection, input.cwd)
  const hadProfile = Boolean(input.installedDerivedAsk || input.acquiredPermissionProfile)
  if (configResult.status !== 'ok') {
    return hadProfile ? undefined : { kind: 'sandbox', sandboxPolicy: { type: 'readOnly' } }
  }
  const analysis = analyzeCodexDefaultPermissionProfile(configResult.rawConfig)
  if (!analysis) {
    return hadProfile ? undefined : { kind: 'sandbox', sandboxPolicy: { type: 'readOnly' } }
  }
  if (analysis.askPolicy.kind === 'unusable') {
    throw askProfileRefusal(analysis.askPolicy.profileId, analysis.askPolicy.reason)
  }
  if (input.supportsPermissionProfiles === false) {
    throw askProfileRefusal(
      analysis.id,
      'the running Codex server does not support permission profiles'
    )
  }
  if (input.installedDerivedAsk?.signature !== analysis.askPolicy.signature) {
    return undefined
  }
  const observed = input.observedProfileSandboxes?.get(input.installedDerivedAsk.id)
  const alreadyActiveDerived = Boolean(
    input.launchSandboxIntact &&
    input.acquiredMode === mode &&
    input.acquiredPermissionProfile === input.installedDerivedAsk.id &&
    observed?.type === 'readOnly'
  )
  if (!alreadyActiveDerived) {
    if (input.supportsPermissionProfiles !== true) {
      return undefined
    }
    const rawRequirements = await connection
      .request('configRequirements/read', {}, { timeoutMs: CONFIG_READ_TIMEOUT_MS })
      .catch(() => null)
    const parsedRequirements =
      rawRequirements !== null ? requirements.safeParse(rawRequirements) : null
    if (!parsedRequirements?.success || parsedRequirements.data.requirements !== null) {
      return undefined
    }
  }
  return {
    kind: 'profile',
    permissions: input.installedDerivedAsk.id,
    ...(observed?.type === 'readOnly' ? { reportedSandbox: observed } : {})
  }
}
