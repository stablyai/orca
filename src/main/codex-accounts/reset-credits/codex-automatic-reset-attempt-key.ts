import { createHash } from 'node:crypto'
import type { CodexResetCreditExpectedScope } from '../../../shared/agent-accounts/codex/codex-reset-credit-scope'

function key(parts: readonly unknown[]): string {
  const hash = createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `8${hash.slice(13, 16)}`,
    `8${hash.slice(17, 20)}`,
    hash.slice(20, 32)
  ].join('-')
}

export function expiringResetKey(
  scope: CodexResetCreditExpectedScope,
  expiresAt: number,
  version: 1 | 2 = 2
): string {
  return key(
    version === 1
      ? ['orca-expiring-codex-reset-v1', scope.target, scope.accountId, expiresAt]
      : [
          'orca-expiring-codex-reset-v2',
          scope.target,
          scope.accountId,
          scope.accountRevision,
          expiresAt
        ]
  )
}

function offer(scope: CodexResetCreditExpectedScope): unknown[] | null {
  if (!scope.offerRevision.startsWith('v1:')) {
    return null
  }
  try {
    const value: unknown = JSON.parse(scope.offerRevision.slice(3))
    return Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

export function lowQuotaResetKey(scope: CodexResetCreditExpectedScope): string {
  const revision = offer(scope)
  const windows = [revision?.[4], revision?.[5]].map((window) =>
    Array.isArray(window) ? window.slice(1) : null
  )
  return key([
    'orca-low-quota-codex-reset-v1',
    scope.target,
    scope.accountId,
    scope.accountRevision,
    windows
  ])
}

export function automaticResetReadingAt(scope: CodexResetCreditExpectedScope): number | null {
  const at = offer(scope)?.[6]
  return typeof at === 'number' && Number.isSafeInteger(at) ? at : null
}
