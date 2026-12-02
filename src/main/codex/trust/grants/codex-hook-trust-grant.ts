import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { isCodexAppServerUnsupportedError } from '../../app-server/codex-app-server-session'
import {
  runCodexHookTrustGrantSession,
  type CodexHookTrustGrantRequest,
  type CodexHookTrustGrantSessionResult
} from '../../app-server/codex-app-server-client'
import {
  classifyCodexTrustGrantError,
  emitCodexTrustGrantTelemetry,
  type CodexTrustGrantErrorClass,
  type CodexTrustGrantFallbackReason,
  type CodexTrustGrantVerifyClass
} from './codex-trust-grant-telemetry'
import {
  codexAppServerCapabilityCache,
  getCodexAppServerHostKey,
  type CodexAppServerHostKey
} from '../../app-server/codex-app-server-capability-cache'
import {
  writeCodexTrustGrantLedgerHome,
  type CodexTrustGrantBinaryStamp,
  type CodexTrustGrantLedgerEntry
} from './codex-trust-grant-ledger'
import type { CodexTrustEntry } from '../toml/config-toml-trust'
import {
  resolveCodexTrustGrantHost,
  isWslCodexBackfillIdle,
  type ResolvedCodexTrustGrantHost
} from './codex-trust-grant-host'
import {
  buildExpectedEntries,
  findLedgerGrant,
  type CodexManagedTrustGrantPlan,
  type ExpectedManagedEntry
} from './codex-managed-trust-grant-plan'
import {
  clearCodexTrustGrantCooldown,
  countCodexTrustGrantCooldowns,
  isCodexTrustGrantCoolingDown,
  resetCodexTrustGrantCooldowns,
  startCodexTrustGrantCooldown
} from './codex-trust-grant-cooldown'

// Operational escape hatch, separate from settings, to force computed-trust fallback.
const DISABLE_ENV_FLAG = 'ORCA_DISABLE_CODEX_TRUST_RPC'

export type CodexManagedTrustGrantOutcome =
  | { lane: 'rpc'; entries: CodexTrustEntry[] }
  | {
      lane: 'fallback'
      reason: CodexTrustGrantFallbackReason
      errorClass?: CodexTrustGrantErrorClass
    }

const diagnostics = {
  granted: 0,
  ledgerHits: 0,
  fellBack: 0,
  verifyFailed: 0,
  lastFallbackReason: null as CodexTrustGrantFallbackReason | null
}
export type CodexTrustGrantDiagnostics = typeof diagnostics

export const getCodexTrustGrantDiagnostics = (): CodexTrustGrantDiagnostics => ({ ...diagnostics })

type GrantSessionRunner = (
  request: CodexHookTrustGrantRequest
) => Promise<CodexHookTrustGrantSessionResult>

// #16441: keep sessions async; spawnSync blocked the UI for the entire deadline.
let runSession: GrantSessionRunner = runCodexHookTrustGrantSession

function fallback(
  plan: CodexManagedTrustGrantPlan,
  reason: CodexTrustGrantFallbackReason,
  detail?: unknown,
  verifyClass?: CodexTrustGrantVerifyClass
): CodexManagedTrustGrantOutcome {
  diagnostics.fellBack += 1
  diagnostics.lastFallbackReason = reason
  if (reason === 'verify-failed') {
    diagnostics.verifyFailed += 1
  }
  const errorClass = reason === 'error' ? classifyCodexTrustGrantError(detail) : undefined
  console.warn(
    `[codex-trust-grant] falling back to self-computed trust (reason=${reason}, host=${plan.host.kind})`,
    detail ?? ''
  )
  emitCodexTrustGrantTelemetry({
    outcome: reason === 'verify-failed' ? 'verify_failed' : 'fallback',
    hostKind: plan.host.kind,
    lane: 'managed',
    reason,
    ...(errorClass !== undefined ? { errorClass } : {}),
    ...(verifyClass !== undefined ? { verifyClass } : {})
  })
  return { lane: 'fallback', reason, ...(errorClass !== undefined ? { errorClass } : {}) }
}

type GrantAttempt = {
  plan: CodexManagedTrustGrantPlan
  expected: ExpectedManagedEntry[]
  hostKey: CodexAppServerHostKey
  currentStamp: CodexTrustGrantBinaryStamp | null
  startedAtMs: number
}

async function completeGrant(
  attempt: GrantAttempt,
  result: CodexHookTrustGrantSessionResult
): Promise<CodexManagedTrustGrantOutcome> {
  const { plan, expected, hostKey } = attempt
  const rejectGrant = (
    detail: unknown,
    verifyClass: CodexTrustGrantVerifyClass
  ): CodexManagedTrustGrantOutcome => {
    startCodexTrustGrantCooldown(hostKey)
    return fallback(plan, 'verify-failed', detail, verifyClass)
  }
  if (result.outcome === 'verify-failed') {
    return rejectGrant(result.reason, result.reasonClass)
  }

  const byNormalizedKey = new Map(expected.map((item) => [item.normalizedKey, item]))
  const seenNormalizedKeys = new Set<string>()
  const grantedEntries: CodexTrustEntry[] = []
  const ledgerRecord: Record<string, CodexTrustGrantLedgerEntry> = {}
  for (const granted of result.entries) {
    const match = byNormalizedKey.get(granted.normalizedKey)
    if (!match) {
      return rejectGrant(`unexpected granted key ${granted.key}`, 'unexpected-key')
    }
    if (seenNormalizedKeys.has(granted.normalizedKey)) {
      return rejectGrant(`duplicate granted key ${granted.key}`, 'duplicate-key')
    }
    seenNormalizedKeys.add(granted.normalizedKey)
    grantedEntries.push({ ...match.entry, trustedHash: granted.trustedHash })
    ledgerRecord[granted.normalizedKey] = {
      signature: match.signature,
      trustedHash: granted.trustedHash
    }
  }
  if (seenNormalizedKeys.size !== expected.length) {
    return rejectGrant('granted entry set did not cover expected entries', 'coverage')
  }
  clearCodexTrustGrantCooldown(hostKey)
  try {
    await writeCodexTrustGrantLedgerHome(plan.runtimeHomePath, {
      binary: attempt.currentStamp,
      entries: ledgerRecord
    })
  } catch (error) {
    // Ledger persistence failure only costs another session next launch.
    console.warn('[codex-trust-grant] failed to persist grant ledger', error)
  }
  diagnostics.granted += 1
  console.log(
    `[codex-trust-grant] granted ${grantedEntries.length} managed hook entries via codex app-server ` +
      `(host=${plan.host.kind}, wrote=${result.wroteTrust}, ${Date.now() - attempt.startedAtMs}ms)`
  )
  emitCodexTrustGrantTelemetry({
    outcome: 'granted',
    hostKind: plan.host.kind,
    lane: 'managed'
  })
  return { lane: 'rpc', entries: grantedEntries }
}

async function runGrantAttempt(
  plan: CodexManagedTrustGrantPlan,
  expected: ExpectedManagedEntry[],
  resolvedHost: ResolvedCodexTrustGrantHost,
  hostKey: CodexAppServerHostKey,
  beforeSession: (() => void | Promise<void>) | undefined
): Promise<CodexManagedTrustGrantOutcome> {
  // Callers settle Orca's own hash-bound keys; restoring config would undo concurrent user saves.
  const attempt: GrantAttempt = {
    plan,
    expected,
    hostKey,
    currentStamp: resolvedHost.binaryStamp,
    startedAtMs: Date.now()
  }
  let unsupportedError: unknown
  try {
    return await codexAppServerCapabilityCache.runWithFallback(
      hostKey,
      async () => {
        await assertWslUncPathRunning(plan.tomlPath, plan.host.distro, { allowUserAct: false })
        await beforeSession?.()
        await assertWslUncPathRunning(plan.tomlPath, plan.host.distro, { allowUserAct: false })
        return completeGrant(
          attempt,
          await runSession(
            resolvedHost.buildRequest({
              runtimeHomePath: plan.runtimeHomePath,
              managedCommand: plan.managedCommand,
              expectedTrustKeys: expected.map(({ normalizedKey }) => normalizedKey)
            })
          )
        )
      },
      async () => {
        if (unsupportedError === undefined) {
          // Another launch proved RPC support absent while this probe waited.
          return fallback(plan, 'unsupported-cached')
        }
        clearCodexTrustGrantCooldown(hostKey)
        return fallback(plan, 'unsupported', unsupportedError)
      },
      (error) => {
        if (!isCodexAppServerUnsupportedError(error)) {
          return false
        }
        unsupportedError = error
        return true
      }
    )
  } catch (error) {
    startCodexTrustGrantCooldown(hostKey)
    return fallback(plan, 'error', error)
  }
}

/**
 * Return verified Codex hashes or a fallback marker without throwing; callers compute fallback trust.
 * beforeSession runs only for actual sessions, never ledger hits, cooldowns or cached fallbacks.
 */
export async function grantManagedCodexHookTrust(
  plan: CodexManagedTrustGrantPlan,
  beforeSession?: () => void | Promise<void>
): Promise<CodexManagedTrustGrantOutcome> {
  try {
    if (process.env[DISABLE_ENV_FLAG] === '1') {
      return fallback(plan, 'disabled')
    }
    if (plan.managedEntries.length === 0) {
      return fallback(plan, 'no-managed-entries')
    }
    const expected = buildExpectedEntries(plan)
    const resolvedHost = await resolveCodexTrustGrantHost(plan.host)
    await assertWslUncPathRunning(plan.tomlPath, plan.host.distro, { allowUserAct: false })
    const ledgerEntries = await findLedgerGrant(plan, expected, resolvedHost.binaryStamp)
    if (ledgerEntries !== null) {
      diagnostics.ledgerHits += 1
      return { lane: 'rpc', entries: ledgerEntries }
    }
    const hostKey = getCodexAppServerHostKey(plan.host)
    if (!codexAppServerCapabilityCache.shouldTry(hostKey)) {
      return fallback(plan, 'unsupported-cached')
    }
    if (isCodexTrustGrantCoolingDown(hostKey)) {
      return fallback(plan, 'retry-cached')
    }
    if (!(await isWslCodexBackfillIdle(plan.host))) {
      // Avoid refreshing abandoned backfill leases; unreadable indexes may also be mid-backfill.
      return fallback(plan, 'retry-cached')
    }
    // Codex writes its own records; holding a config lane here would block launches behind cold startup.
    return await runGrantAttempt(plan, expected, resolvedHost, hostKey, beforeSession)
  } catch (error) {
    return fallback(plan, 'error', error)
  }
}

export const _internals = {
  setGrantSessionRunner(runner: GrantSessionRunner | null): void {
    runSession = runner ?? runCodexHookTrustGrantSession
  },
  resetDiagnostics(): void {
    diagnostics.granted = 0
    diagnostics.ledgerHits = 0
    diagnostics.fellBack = 0
    diagnostics.verifyFailed = 0
    diagnostics.lastFallbackReason = null
    resetCodexTrustGrantCooldowns()
  },
  transientCooldownCountForTests(): number {
    return countCodexTrustGrantCooldowns()
  }
}
