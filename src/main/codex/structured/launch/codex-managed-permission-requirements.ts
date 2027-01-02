import type {
  AgentChatPermissionChoice,
  AgentChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  codexStructuredPermissionPolicy,
  type CodexStructuredPermissionPolicy
} from '#shared/agent-launch/permissions/codex-permission-policy'
import { asPlainRecord } from '#shared/validation/plain-record'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'

const REQUIREMENTS_READ_TIMEOUT_MS = 2_000
const CODEX_MODES: readonly AgentChatPermissionMode[] = ['ask', 'auto', 'full-access']

const APPROVAL_POLICIES: Readonly<Record<string, string>> = {
  onrequest: 'on-request',
  never: 'never',
  untrusted: 'untrusted',
  onfailure: 'on-failure'
}

const SANDBOX_MODES: Readonly<Record<string, string>> = {
  readonly: 'read-only',
  workspacewrite: 'workspace-write',
  dangerfullaccess: 'danger-full-access',
  externalsandbox: 'external-sandbox'
}

const APPROVALS_REVIEWERS: Readonly<Record<string, string>> = {
  user: 'user',
  autoreview: 'auto_review',
  guardiansubagent: 'auto_review'
}

export type CodexManagedPermissionRequirements = {
  /** Absent means unrestricted; present set enumerates permitted canonical approval policies. */
  allowedApprovalPolicies?: ReadonlySet<string>
  /** Absent means unrestricted; present set enumerates permitted canonical sandbox modes. */
  allowedSandboxModes?: ReadonlySet<string>
  /** Absent means unrestricted; present set enumerates permitted canonical approvals reviewers. */
  allowedApprovalsReviewers?: ReadonlySet<string>
}

function normalizeToken(value: unknown): string | null {
  return typeof value === 'string'
    ? value
        .trim()
        .toLowerCase()
        .replace(/[-_\s]+/g, '')
    : null
}

function readAllowedSet(
  source: Record<string, unknown>,
  keys: readonly [string, string],
  table: Readonly<Record<string, string>>
): ReadonlySet<string> | undefined {
  const raw = source[keys[0]] ?? source[keys[1]]
  if (!Array.isArray(raw)) {
    return undefined
  }
  const allowed = new Set<string>()
  for (const entry of raw) {
    const token = normalizeToken(entry)
    const canonical = token === null ? undefined : table[token]
    if (canonical !== undefined) {
      allowed.add(canonical)
    }
  }
  return allowed
}

/** Parses `configRequirements/read` into canonical allowed sets; null means unmanaged or unreadable. */
export function parseCodexManagedPermissionRequirements(
  raw: unknown
): CodexManagedPermissionRequirements | null {
  const requirements = asPlainRecord(asPlainRecord(raw)?.requirements)
  if (!requirements) {
    return null
  }
  const allowedApprovalPolicies = readAllowedSet(
    requirements,
    ['allowedApprovalPolicies', 'allowed_approval_policies'],
    APPROVAL_POLICIES
  )
  const allowedSandboxModes = readAllowedSet(
    requirements,
    ['allowedSandboxModes', 'allowed_sandbox_modes'],
    SANDBOX_MODES
  )
  const allowedApprovalsReviewers = readAllowedSet(
    requirements,
    ['allowedApprovalsReviewers', 'allowed_approvals_reviewers'],
    APPROVALS_REVIEWERS
  )
  return {
    ...(allowedApprovalPolicies ? { allowedApprovalPolicies } : {}),
    ...(allowedSandboxModes ? { allowedSandboxModes } : {}),
    ...(allowedApprovalsReviewers ? { allowedApprovalsReviewers } : {})
  }
}

export async function readCodexManagedPermissionRequirements(
  connection: Pick<CodexAppServerConnection, 'request'>,
  timeoutMs?: number | null,
  readOnly?: unknown
): Promise<CodexManagedPermissionRequirements | null> {
  if (readOnly) {
    return null
  }
  try {
    const raw = await connection.request(
      'configRequirements/read',
      {},
      {
        timeoutMs:
          timeoutMs === null || timeoutMs === undefined
            ? REQUIREMENTS_READ_TIMEOUT_MS
            : Math.min(timeoutMs, REQUIREMENTS_READ_TIMEOUT_MS)
      }
    )
    return parseCodexManagedPermissionRequirements(raw)
  } catch {
    return null
  }
}

function isCodexPermissionPolicyAllowed(
  policy: CodexStructuredPermissionPolicy,
  requirements: CodexManagedPermissionRequirements | null | undefined
): boolean {
  if (!requirements) {
    return true
  }
  if (
    requirements.allowedApprovalPolicies !== undefined &&
    !requirements.allowedApprovalPolicies.has(policy.approvalPolicy)
  ) {
    return false
  }
  if (
    requirements.allowedSandboxModes !== undefined &&
    !requirements.allowedSandboxModes.has(policy.sandbox)
  ) {
    return false
  }
  if (
    'approvalsReviewer' in policy &&
    requirements.allowedApprovalsReviewers !== undefined &&
    !requirements.allowedApprovalsReviewers.has(policy.approvalsReviewer)
  ) {
    return false
  }
  return true
}

export function isCodexPermissionModeDisallowed(
  mode: AgentChatPermissionChoice,
  requirements: CodexManagedPermissionRequirements | null | undefined
): boolean {
  return (
    mode !== 'own' &&
    !isCodexPermissionPolicyAllowed(codexStructuredPermissionPolicy(mode), requirements)
  )
}

export function disallowedCodexPermissionModes(
  requirements: CodexManagedPermissionRequirements | null | undefined
): readonly AgentChatPermissionMode[] {
  if (!requirements) {
    return []
  }
  return CODEX_MODES.filter((mode) => isCodexPermissionModeDisallowed(mode, requirements))
}

function resolveCodexPermissionPolicyForRequirements(
  policy: CodexStructuredPermissionPolicy | undefined,
  requirements: CodexManagedPermissionRequirements | null | undefined
): CodexStructuredPermissionPolicy | undefined {
  if (!policy || isCodexPermissionPolicyAllowed(policy, requirements)) {
    return policy
  }
  const ask = codexStructuredPermissionPolicy('ask')
  return isCodexPermissionPolicyAllowed(ask, requirements) ? ask : undefined
}

/** Keeps an allowed launch policy, else falls back to Ask or omits overrides for Codex's defaults. */
export function applyCodexManagedPermissionRequirements<
  T extends { readOnly?: unknown; permissionPolicy?: CodexStructuredPermissionPolicy }
>(
  launch: T,
  requirements: CodexManagedPermissionRequirements | null | undefined
): Omit<T, 'permissionPolicy'> & { permissionPolicy?: CodexStructuredPermissionPolicy } {
  if (launch.readOnly || !launch.permissionPolicy) {
    return launch
  }
  const permissionPolicy = resolveCodexPermissionPolicyForRequirements(
    launch.permissionPolicy,
    requirements
  )
  if (permissionPolicy === launch.permissionPolicy) {
    return launch
  }
  const { permissionPolicy: _original, ...rest } = launch
  return {
    ...rest,
    ...(permissionPolicy ? { permissionPolicy } : {})
  }
}

/** Resolves a chat permission choice to a mode accepted by managed requirements. */
export function resolveCodexPermissionModeForRequirements(
  mode: AgentChatPermissionChoice,
  requirements: CodexManagedPermissionRequirements | null | undefined
): AgentChatPermissionChoice {
  if (mode === 'own' || !isCodexPermissionModeDisallowed(mode, requirements)) {
    return mode
  }
  return isCodexPermissionModeDisallowed('ask', requirements) ? 'own' : 'ask'
}

export function acquiredCodexPermissionMode(
  readOnly: unknown,
  requested: AgentChatPermissionChoice | undefined,
  requirements: CodexManagedPermissionRequirements | null | undefined
): AgentChatPermissionChoice {
  const mode = requested ?? 'ask'
  return readOnly ? mode : resolveCodexPermissionModeForRequirements(mode, requirements)
}
