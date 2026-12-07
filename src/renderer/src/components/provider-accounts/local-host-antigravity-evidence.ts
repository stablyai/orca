import { documentShown } from '@/components/settings/accounts/providers/use-agy-login-change'
import { registerStaleDocumentVisibilityRecovery } from '@/components/terminal-pane/viewport/visibility/stale-document-visibility'
import { agyLoginRevisions } from '@/runtime/provider-accounts/sign-in/agy-login-revision-store'
import {
  callAntigravityAccounts,
  LOCAL_HOST_ANTIGRAVITY_ACCOUNTS_CHANGED_EVENT
} from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }
const HOST_ANTIGRAVITY_TARGET = { runtime: 'host' as const }

const listeners = new Set<() => void>()
let proven = false
let generation = 0
let appliedGeneration = -1
let pending: { gen: number; promise: Promise<boolean> } | null = null
let stopLogin: (() => void) | null = null
let stopOuter: (() => void) | null = null
let visible = false

function refresh(gen: number): void {
  if (pending && pending.gen >= gen) {
    return
  }
  const promise = callAntigravityAccounts(LOCAL_TARGET, HOST_ANTIGRAVITY_TARGET, 'List').then(
    (state) => state.accounts.length >= 2
  )
  const entry = { gen, promise }
  pending = entry
  const clear = (): void => {
    if (pending === entry) {
      pending = null
    }
  }
  void promise.then((nextProven) => {
    clear()
    if (listeners.size === 0 || gen < appliedGeneration || gen < generation) {
      return
    }
    appliedGeneration = gen
    if (proven !== nextProven) {
      proven = nextProven
      for (const listener of listeners) {
        listener()
      }
    }
  }, clear)
}

function startObservation(): void {
  if (stopLogin) {
    return
  }
  let lastLogin = agyLoginRevisions.read(LOCAL_TARGET)
  const unsubscribeLogin = agyLoginRevisions.subscribe(() => {
    const next = agyLoginRevisions.read(LOCAL_TARGET)
    if (
      next.kind !== 'known' ||
      (lastLogin.kind === 'known' && next.state.login === lastLogin.state.login)
    ) {
      return
    }
    const changed = lastLogin.kind === 'known'
    lastLogin = next
    if (changed) {
      refresh(++generation)
    }
  })
  const releaseLogin = agyLoginRevisions.observe(LOCAL_TARGET)
  stopLogin = () => {
    releaseLogin()
    unsubscribeLogin()
  }
  refresh(++generation)
}

/** Subscribes to local host Antigravity 2+ account evidence, gated on document visibility. */
export function subscribeLocalHostAntigravityEvidence(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    visible = documentShown()
    const onAccountsChanged = (): void => {
      const nextGen = ++generation
      if (visible) {
        refresh(nextGen)
      }
    }
    const onVisibilityChange = (): void => {
      const now = documentShown()
      if (now === visible) {
        return
      }
      visible = now
      if (now) {
        startObservation()
      } else {
        stopLogin?.()
        stopLogin = null
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    const unregisterRecovery = registerStaleDocumentVisibilityRecovery(onVisibilityChange)
    if (typeof window !== 'undefined') {
      window.addEventListener(LOCAL_HOST_ANTIGRAVITY_ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
    }
    stopOuter = () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
      unregisterRecovery()
      if (typeof window !== 'undefined') {
        window.removeEventListener(LOCAL_HOST_ANTIGRAVITY_ACCOUNTS_CHANGED_EVENT, onAccountsChanged)
      }
    }
    if (visible) {
      startObservation()
    }
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopLogin?.()
      stopLogin = null
      stopOuter?.()
      stopOuter = null
      visible = false
      proven = false
      appliedGeneration = -1
      pending = null
    }
  }
}

export const readLocalHostAntigravitySnapshot = (): boolean => proven
