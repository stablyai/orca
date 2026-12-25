import { isSystemSessionEnding } from '../../crash-reporting/process-exits/expected-teardown-state'
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import type { PiRpcSessionDeps } from './rpc-session-contracts'
import type { PiRpcSession } from './rpc-session'

export function waitForPiExit(exit?: ReturnType<typeof deliverPiExit>): Promise<void> {
  return exit?.delivery ?? Promise.resolve()
}

export function deliverPiExit(
  session: PiRpcSession,
  deps: PiRpcSessionDeps,
  error: Error,
  { expected, exit }: { expected: boolean; exit: ProviderProcessExit },
  publish: (observedAt: number, requestedClose?: boolean) => Promise<void>
): { delivery: Promise<void>; release?: () => void } {
  const observedAt = Date.now()
  const fields = { scope: 'pi-exit', sessionId: session.input.identity.sessionId }
  const failed = (cause: unknown) =>
    deps.logger.error('Pi exit publication failed', { ...fields, error: cause })
  if (
    (deps.platform ?? process.platform) !== 'win32' ||
    exit.code !== 0x40010004 ||
    expected ||
    session.requestedClose ||
    !session.openedLink ||
    exit.processless ||
    exit.outcomeLost ||
    exit.ownerLost ||
    exit.relayStop
  ) {
    return { delivery: publish(observedAt).catch(failed) }
  }
  session.failure ??= error
  deps.logger.warn('Holding Pi exit for Windows session end', fields)
  const pending = Promise.withResolvers<void>()
  let finished = false
  const finish = () => {
    if (finished) {
      return
    }
    finished = true
    clearTimeout(timer)
    const ending = isSystemSessionEnding()
    deps.logger.warn(
      ending ? 'Dropped Pi exit at Windows session end' : 'Publishing held Pi exit',
      fields
    )
    pending.resolve(ending ? undefined : publish(observedAt, false))
  }
  const timer = setTimeout(finish, 10_000)
  if (isSystemSessionEnding()) {
    finish()
  }
  return { delivery: pending.promise.catch(failed), release: finish }
}
