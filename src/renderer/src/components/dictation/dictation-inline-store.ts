import { useEffect, type RefObject } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import type { DictationState } from '../../../../shared/speech/speech-types'
import {
  followDictationDraft,
  subscribeDictationComposerTargets
} from './dictation-composer-registry'
import { captureInsertionTarget, type DictationInsertionTarget } from './dictation-insertion-target'
import type { DictationKeptRecording } from './dictation-kept-recording'
import type { DictationFailureKind } from './dictation-toasts'
import type { DictationQueuedSendKind } from './use-dictation-queued-send'

export type DictationInlineSession = {
  scopeKey: string
  captureLive: boolean
  recordingStartedAt: number | null
  failure: DictationFailureKind | null
  queued: DictationQueuedSendKind | null
  cleaning: boolean
  recordingKey: number
}

type DictationInlineStoreState = {
  session: DictationInlineSession | null
  /** Reference-counted mounted docked composers ready to render dictation inline for a scope. */
  hostCounts: ReadonlyMap<string, number>
}

const initialState: DictationInlineStoreState = {
  session: null,
  hostCounts: new Map()
}

const dictationInlineStore = createStore<DictationInlineStoreState>(() => initialState)

function sameSession(
  left: DictationInlineSession | null,
  right: DictationInlineSession | null
): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.scopeKey === right.scopeKey &&
      left.captureLive === right.captureLive &&
      left.recordingStartedAt === right.recordingStartedAt &&
      left.failure === right.failure &&
      left.queued === right.queued &&
      left.cleaning === right.cleaning &&
      left.recordingKey === right.recordingKey)
  )
}

export function publishInlineDictationSession(session: DictationInlineSession | null): void {
  if (sameSession(dictationInlineStore.getState().session, session)) {
    return
  }
  dictationInlineStore.setState({ session })
}

/** Registers a visible docked chat composer as the inline host for `scopeKey` while mounted. */
export function claimInlineDictationHost(scopeKey: string): () => void {
  const prev = dictationInlineStore.getState().hostCounts
  const next = new Map(prev)
  next.set(scopeKey, (next.get(scopeKey) ?? 0) + 1)
  dictationInlineStore.setState({ hostCounts: next })
  return () => {
    const current = dictationInlineStore.getState().hostCounts
    const count = current.get(scopeKey) ?? 0
    if (count <= 0) {
      return
    }
    const updated = new Map(current)
    if (count === 1) {
      updated.delete(scopeKey)
    } else {
      updated.set(scopeKey, count - 1)
    }
    dictationInlineStore.setState({ hostCounts: updated })
  }
}

export function useInlineDictationSession(scopeKey: string | null): DictationInlineSession | null {
  return useStore(dictationInlineStore, (state) =>
    scopeKey && state.session?.scopeKey === scopeKey ? state.session : null
  )
}

export function useIsInlineDictationHosted(): boolean {
  return useStore(
    dictationInlineStore,
    (state) => state.session !== null && (state.hostCounts.get(state.session.scopeKey) ?? 0) > 0
  )
}

export function resetInlineDictationStore(): void {
  dictationInlineStore.setState(initialState)
}

function readActiveComposerScopeKey(
  keptRef: RefObject<DictationKeptRecording | null>
): string | null {
  const target = keptRef.current?.target
  return target?.kind === 'composer' && !target.discarded && target.scopeKey
    ? target.scopeKey
    : null
}

/** Preserves the owning composer when starting a fresh dictation over a failed inline bar. */
export function captureDictationInsertionTarget(
  phase: DictationState,
  keptRef: RefObject<DictationKeptRecording | null>
): DictationInsertionTarget | null {
  const failedComposer =
    phase === 'error' &&
    keptRef.current?.target?.kind === 'composer' &&
    !keptRef.current.target.discarded
      ? keptRef.current.target
      : null
  const captured = captureInsertionTarget()
  if (captured || !failedComposer) {
    return captured
  }
  followDictationDraft(failedComposer)
  return failedComposer
}

/** Keeps the inline dictation store synced with the active composer scope while dictation runs. */
export function useDictationInlinePublisher(
  dictationState: DictationState,
  keptRef: RefObject<DictationKeptRecording | null>,
  state: Omit<DictationInlineSession, 'scopeKey'>
): void {
  const { captureLive, recordingStartedAt, failure, queued, cleaning, recordingKey } = state

  useEffect(() => {
    if (dictationState === 'idle') {
      publishInlineDictationSession(null)
      return
    }
    const sync = (): void => {
      const scopeKey = readActiveComposerScopeKey(keptRef)
      publishInlineDictationSession(
        scopeKey
          ? { scopeKey, captureLive, recordingStartedAt, failure, queued, cleaning, recordingKey }
          : null
      )
    }
    sync()
    return subscribeDictationComposerTargets(sync)
  }, [
    dictationState,
    keptRef,
    captureLive,
    recordingStartedAt,
    failure,
    queued,
    cleaning,
    recordingKey
  ])

  useEffect(() => () => publishInlineDictationSession(null), [])
}
