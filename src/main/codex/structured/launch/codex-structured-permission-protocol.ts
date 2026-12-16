import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { CodexStructuredPermissionPolicy } from '../../../../shared/agent-launch/permissions/codex-permission-policy'
import {
  isCodexAppServerRequestError,
  isCodexMethodRefusal
} from '../../app-server/codex-app-server-request-error'
import {
  isNonBlankString,
  isRecord,
  type CodexInstalledDerivedAsk
} from './codex-structured-permission-profile'
import type { CodexSandboxPolicy } from './codex-structured-sandbox-policy'

export type CodexTurnPreparedPermission =
  | { kind: 'inherit' }
  | { kind: 'sandbox'; sandboxPolicy: CodexSandboxPolicy }
  | {
      kind: 'profile'
      permissions: string
      reportedSandbox?: CodexSandboxPolicy | 'read-only' | 'workspace-write'
    }

export type CodexOpenedPermissionReceipt = {
  permissionProfile?: string
  supportsPermissionProfiles?: boolean
  installedDerivedAsk?: CodexInstalledDerivedAsk
  preserveThreadPermissionOnAuto?: true
}

export type CodexSessionPermissions = {
  acquiredMode: AgentChatPermissionChoice
  readOnly?: true
  appliedMode?: AgentChatPermissionChoice
  acquiredSandbox?: CodexSandboxPolicy
  acquiredPermissionProfile?: string
  supportsPermissionProfiles?: boolean
  installedDerivedAsk?: CodexInstalledDerivedAsk
  preserveThreadPermissionOnAuto?: true
  observedProfileSandboxes?: Map<string, CodexSandboxPolicy>
  launchSandboxIntact: boolean
  cwd: string
  visualsFolder?: string
  preparedMode?: AgentChatPermissionChoice
  preparedAuto?: CodexTurnPreparedPermission
  preparedAsk?: CodexTurnPreparedPermission
}

export function codexExcludeEnvConfig(
  configRead: unknown,
  envKey: string
): Record<string, unknown> {
  const config = isRecord(configRead) ? configRead.config : undefined
  const policy = isRecord(config) ? config.shell_environment_policy : undefined
  if (isRecord(policy) && Object.hasOwn(policy, 'filters') && isRecord(policy.filters)) {
    return { [`shell_environment_policy.filters.${envKey}`]: 'exclude' }
  }
  const exclude = isRecord(policy) ? policy.exclude : undefined
  const existing = Array.isArray(exclude)
    ? exclude.filter((item): item is string => typeof item === 'string')
    : []
  return { 'shell_environment_policy.exclude': [...new Set([...existing, envKey])] }
}

export function readCodexActivePermissionProfileId(value: unknown): string | undefined {
  const id = isRecord(value) && isNonBlankString(value.id) ? value.id : undefined
  return id && !id.startsWith(':') ? id : undefined
}

export function isCodexConfigReadUnsupportedError(error: unknown): boolean {
  return isCodexMethodRefusal(error)
}

const UNKNOWN_PERMISSIONS_FIELD =
  /\bunknown field (?:`permissions`|'permissions'|"permissions"|permissions(?![A-Za-z0-9_-]))/i

export function isCodexPermissionsParamUnsupportedError(error: unknown): boolean {
  if (
    !isCodexAppServerRequestError(error) ||
    (error.method !== 'thread/start' && error.method !== 'thread/resume') ||
    (error.code !== -32600 && error.code !== -32602)
  ) {
    return false
  }
  const text = error.providerDiagnostic?.text ?? error.message
  return (
    UNKNOWN_PERMISSIONS_FIELD.test(text) ||
    /\bthread\/(?:start|resume)\.permissions\s+requires\s+experimentalApi\b/i.test(text)
  )
}

export function codexThreadPermissionParams(
  permissionPolicy: CodexStructuredPermissionPolicy | undefined,
  permissionProfile: string | undefined,
  useProfile: boolean,
  omitSandbox = false
): Record<string, unknown> | undefined {
  if (!permissionPolicy) {
    return undefined
  }
  if (omitSandbox) {
    return {
      approvalPolicy: permissionPolicy.approvalPolicy,
      ...('approvalsReviewer' in permissionPolicy
        ? { approvalsReviewer: permissionPolicy.approvalsReviewer }
        : {})
    }
  }
  if (!useProfile || !permissionProfile) {
    return permissionPolicy
  }
  return {
    approvalPolicy: permissionPolicy.approvalPolicy,
    ...('approvalsReviewer' in permissionPolicy
      ? { approvalsReviewer: permissionPolicy.approvalsReviewer }
      : {}),
    permissions: permissionProfile
  }
}

/** Fail closed if Ask opened with a permission profile that did not yield a read-only sandbox receipt. */
export function assertCodexAskReceipt(
  result: Record<string, unknown>,
  expectedProfileId: string | undefined,
  sandbox: CodexSandboxPolicy | undefined
): void {
  if (!expectedProfileId) {
    return
  }
  if (sandbox?.type !== 'readOnly') {
    throw new Error(
      `codex opened Ask mode with sandbox "${sandbox?.type ?? 'unknown'}" instead of readOnly for permission profile "${expectedProfileId}"`
    )
  }
  const active = Object.hasOwn(result, 'activePermissionProfile')
    ? result.activePermissionProfile
    : undefined
  const activeId = isRecord(active) && typeof active.id === 'string' ? active.id : null
  if (activeId !== expectedProfileId) {
    throw new Error(
      `codex opened Ask mode with activePermissionProfile "${activeId ?? 'null'}" instead of "${expectedProfileId}"`
    )
  }
}

export function codexThreadOpenSettings(
  launch: {
    cwd: string
    permissionPolicy?: CodexStructuredPermissionPolicy
    permissionProfile?: string
    installedDerivedAsk?: CodexInstalledDerivedAsk
    omitSandboxOnOpen?: boolean
  },
  config: Record<string, unknown>,
  useProfile: boolean
): Record<string, unknown> {
  const effectiveConfig =
    useProfile || !launch.installedDerivedAsk
      ? config
      : Object.fromEntries(
          Object.entries(config).filter(([key]) => key !== launch.installedDerivedAsk?.configKey)
        )
  return {
    cwd: launch.cwd,
    ...codexThreadPermissionParams(
      launch.permissionPolicy,
      launch.permissionProfile,
      useProfile,
      launch.omitSandboxOnOpen === true
    ),
    ...(Object.keys(effectiveConfig).length > 0 ? { config: effectiveConfig } : {})
  }
}

export function codexOpenedPermissionReceipt(input: {
  result: Record<string, unknown>
  permissionPolicy?: CodexStructuredPermissionPolicy
  permissionProfile?: string
  installedDerivedAsk?: CodexInstalledDerivedAsk
  omitSandboxOnOpen?: boolean
  sandbox?: CodexSandboxPolicy
  useProfile: boolean
  permissionsFallback: boolean
}): CodexOpenedPermissionReceipt {
  if (
    input.permissionPolicy?.sandbox === 'read-only' &&
    (input.useProfile || input.permissionsFallback)
  ) {
    assertCodexAskReceipt(input.result, input.permissionProfile, input.sandbox)
  }
  const hasActiveProfileField = Object.hasOwn(input.result, 'activePermissionProfile')
  const permissionProfile = hasActiveProfileField
    ? readCodexActivePermissionProfileId(input.result.activePermissionProfile)
    : undefined
  const confirmedProfile = Boolean(
    input.useProfile && input.permissionProfile && permissionProfile === input.permissionProfile
  )
  const supportsPermissionProfiles = input.permissionsFallback
    ? false
    : hasActiveProfileField
      ? true
      : undefined
  const installedDerivedAsk =
    !input.permissionsFallback && confirmedProfile ? input.installedDerivedAsk : undefined
  const preserveThreadPermissionOnAuto = Boolean(
    input.permissionPolicy?.sandbox === 'workspace-write' &&
    !permissionProfile &&
    !input.permissionsFallback &&
    (input.useProfile || input.omitSandboxOnOpen)
  )
  return {
    ...(permissionProfile ? { permissionProfile } : {}),
    ...(supportsPermissionProfiles !== undefined ? { supportsPermissionProfiles } : {}),
    ...(installedDerivedAsk ? { installedDerivedAsk } : {}),
    ...(preserveThreadPermissionOnAuto ? { preserveThreadPermissionOnAuto: true as const } : {})
  }
}
