import type { Session } from './session'
import type { SessionShellReadyBarrier } from './session-shell-ready-barrier'

type Binding = {
  barrier: SessionShellReadyBarrier
  close?: () => void
  bound: boolean
  retired: boolean
}
const bindings = new WeakMap<Session, Binding>()

export function register(session: Session, barrier: SessionShellReadyBarrier): void {
  bindings.set(session, { barrier, bound: false, retired: false })
}

export function bind(session: Session, close: () => void): void {
  const binding = bindings.get(session)
  if (
    !binding ||
    binding.bound ||
    binding.retired ||
    !session.isAlive ||
    session.getMasterFd() === null
  ) {
    throw new Error('worker_lifecycle_session_unavailable')
  }
  binding.bound = true
  binding.close = close
}

export function waitForIdentity(session: Session, signal: AbortSignal): Promise<number> {
  const binding = bindings.get(session)
  if (!binding || binding.retired) {
    return Promise.reject(new Error('worker_lifecycle_session_unavailable'))
  }
  return binding.barrier.waitForIdentity(signal)
}

export function retire(session: Session): void {
  const binding = bindings.get(session)
  if (!binding || binding.retired) {
    return
  }
  binding.retired = true
  binding.close?.()
}

export function claimTermination(session: Session, claimed: boolean): boolean {
  if (claimed) {
    retire(session)
  }
  return claimed
}
