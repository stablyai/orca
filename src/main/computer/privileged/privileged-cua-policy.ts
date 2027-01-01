import { privilegedCuaDigest, type PrivilegedCuaPlan } from './privileged-cua-contract'

export type PrivilegedCuaGreenPass = Readonly<{
  id: string
  host: Uint8Array
  panes: readonly (1 | 2)[]
  issuedAt: number
  expiresAt: number
  durationHours: 1 | 4 | 24
  remainingSteps: number
}>

export type PrivilegedCuaPolicyDecision = Readonly<{
  leaseID?: string
  planDigest: Uint8Array
  nonce: Uint8Array
  expiresAt: number
  allowedPanes: readonly (1 | 2)[]
  remainingSteps: number
  revoked: boolean
  auditCommitted: boolean
}>

/** Contract only: Phase 1 installs no adapter or Green Pass path.
 * Implementations authenticate their online provider and atomically commit quota spend and audit intent.
 * This hook cannot enable a native provider: the installed native executor must enforce the same contract. */
export type PrivilegedCuaPolicyVerifier = {
  authorize(
    request: Readonly<{ plan: PrivilegedCuaPlan; leaseID?: string; signal: AbortSignal }>
  ): Promise<PrivilegedCuaPolicyDecision>
}

export async function verifyPrivilegedCuaPolicy(
  plan: PrivilegedCuaPlan,
  authorization: { mode: 'biometric' } | { mode: 'green-pass'; lease: PrivilegedCuaGreenPass },
  verifier: PrivilegedCuaPolicyVerifier | undefined,
  now: number,
  signal?: AbortSignal
): Promise<void> {
  const digest = privilegedCuaDigest(plan)
  const started = performance.now()
  let expiresAt = plan.expiresAt
  if (signal?.aborted) {
    throw new Error('policy_denied')
  }
  if (!Number.isSafeInteger(now) || now < plan.issuedAt || now >= plan.expiresAt) {
    throw new Error('policy_denied')
  }
  let leaseID: string | undefined
  if (authorization.mode === 'green-pass') {
    const lease = authorization.lease
    if (
      !verifier ||
      ![1, 4, 24].includes(lease.durationHours) ||
      !lease.id ||
      Buffer.byteLength(lease.id, 'utf8') > 256 ||
      !Number.isSafeInteger(lease.issuedAt) ||
      !Number.isSafeInteger(lease.expiresAt) ||
      lease.expiresAt - lease.issuedAt !== lease.durationHours * 3600 ||
      now < lease.issuedAt ||
      now >= lease.expiresAt ||
      !Buffer.from(lease.host).equals(plan.host) ||
      lease.panes.length !== 1 ||
      lease.panes[0] !== plan.pane ||
      !Number.isSafeInteger(lease.remainingSteps) ||
      lease.remainingSteps < 1
    ) {
      throw new Error('policy_denied')
    }
    leaseID = lease.id
    expiresAt = Math.min(expiresAt, lease.expiresAt)
  }
  if (!verifier) {
    return
  }
  const controller = new AbortController()
  const cancel = (): void => controller.abort()
  signal?.addEventListener('abort', cancel, { once: true })
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const decision = await Promise.race([
      verifier.authorize({ plan, leaseID, signal: controller.signal }),
      new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(new Error('policy_denied')), {
          once: true
        })
      }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          controller.abort()
          reject(new Error('policy_denied'))
        }, 2000)
      })
    ])
    const currentNow = now + Math.floor((performance.now() - started) / 1000)
    if (
      controller.signal.aborted ||
      decision.leaseID !== leaseID ||
      currentNow >= expiresAt ||
      decision.revoked ||
      !decision.auditCommitted ||
      !Buffer.from(decision.planDigest).equals(digest) ||
      !Buffer.from(decision.nonce).equals(plan.nonce) ||
      !Number.isSafeInteger(decision.expiresAt) ||
      decision.expiresAt <= currentNow ||
      decision.expiresAt > expiresAt ||
      decision.allowedPanes.length !== 1 ||
      decision.allowedPanes[0] !== plan.pane ||
      !Number.isSafeInteger(decision.remainingSteps) ||
      decision.remainingSteps < 1
    ) {
      throw new Error('policy_denied')
    }
  } catch {
    throw new Error('policy_denied')
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
    controller.abort()
  }
}
