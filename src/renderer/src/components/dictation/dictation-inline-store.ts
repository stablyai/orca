import { useEffect, type RefObject } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import type { DictationState } from '../../../../shared/speech/speech-types'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import {
  followDictationDraft,
  getDictationComposerElement,
  subscribeDictationComposerTargets
} from './dictation-composer-registry'
import { captureInsertionTarget, type DictationInsertionTarget } from './dictation-insertion-target'
import type { DictationKeptRecording } from './dictation-kept-recording'
import type { DictationFailureKind } from './dictation-toasts'
import type { DictationQueuedSendKind } from './use-dictation-queued-send'

export type DictationRecordingClock = {
  startedAt: number | null
  stoppedAt: number | null
}

export const IDLE_DICTATION_CLOCK: DictationRecordingClock = { startedAt: null, stoppedAt: null }

export function startDictationClock(
  prev: DictationRecordingClock,
  phase: DictationState
): DictationRecordingClock {
  if (phase !== 'starting' && phase !== 'listening') {
    return prev
  }
  return prev.startedAt !== null ? prev : { startedAt: performance.now(), stoppedAt: null }
}

export function transitionDictationClock(
  prev: DictationRecordingClock,
  phase: DictationState
): DictationRecordingClock {
  if (phase === 'idle') {
    return IDLE_DICTATION_CLOCK
  }
  if (
    (phase === 'stopping' || phase === 'error') &&
    prev.startedAt !== null &&
    prev.stoppedAt === null
  ) {
    return { ...prev, stoppedAt: performance.now() }
  }
  return prev
}

export type DictationInlineSession = {
  scopeKey: string
  captureLive: boolean
  recordingStartedAt: number | null
  recordingStoppedAt: number | null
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
      left.recordingStoppedAt === right.recordingStoppedAt &&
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

export type CapturedDictationTarget = {
  target: DictationInsertionTarget | null
  inherited: boolean
}

function retainFailedComposerTarget(
  keptRef: RefObject<DictationKeptRecording | null>
): DictationInsertionTarget | null {
  const target = keptRef.current?.target
  if (
    target?.kind !== 'composer' ||
    target.discarded ||
    !target.scopeKey ||
    (dictationInlineStore.getState().hostCounts.get(target.scopeKey) ?? 0) <= 0 ||
    hasVisibleOverlay({ ignoreDismissed: true })
  ) {
    return null
  }
  const root = getDictationComposerElement(target.scopeKey) ?? target.root
  const doc = root.ownerDocument
  const activeEl = doc.activeElement
  const chatRoot = root.closest('[data-native-chat-root]')
  const unfocusedBody =
    activeEl === null || activeEl === doc.body || activeEl === doc.documentElement
  const visibleChatRoots = unfocusedBody
    ? [...doc.querySelectorAll('[data-native-chat-root]')].filter(
        (node) => node.closest('[hidden], [inert]') === null
      )
    : []
  const ownsInteraction = unfocusedBody
    ? chatRoot !== null && visibleChatRoots.length === 1 && visibleChatRoots[0] === chatRoot
    : root.contains(activeEl) || (chatRoot !== null && chatRoot.contains(activeEl))
  if (!ownsInteraction) {
    return null
  }
  followDictationDraft(target)
  return target
}

/** Preserves the owning composer only when its inline error bar is still hosted and owns focus. */
export function captureDictationInsertionTarget(
  phase: DictationState,
  keptRef: RefObject<DictationKeptRecording | null>
): CapturedDictationTarget {
  const captured = captureInsertionTarget()
  if (captured || phase !== 'error') {
    return { target: captured, inherited: false }
  }
  return { target: retainFailedComposerTarget(keptRef), inherited: true }
}

/** Revalidates an inherited failed-recording target after async model readiness completes. */
export function resolveReadyDictationInsertionTarget(
  initial: CapturedDictationTarget,
  phase: DictationState,
  keptRef: RefObject<DictationKeptRecording | null>
): DictationInsertionTarget | null {
  if (!initial.inherited || !initial.target) {
    return initial.target
  }
  return phase === 'error' ? retainFailedComposerTarget(keptRef) : null
}

/** Keeps the inline dictation store synced with the active composer scope while dictation runs. */
export function useDictationInlinePublisher(
  dictationState: DictationState,
  keptRef: RefObject<DictationKeptRecording | null>,
  state: Omit<DictationInlineSession, 'scopeKey' | 'recordingStartedAt' | 'recordingStoppedAt'> & {
    recordingClock: DictationRecordingClock
  }
): { recordingStartedAt: number | null; recordingStoppedAt: number | null } {
  const { captureLive, recordingClock, failure, queued, cleaning, recordingKey } = state
  const { startedAt: recordingStartedAt, stoppedAt: recordingStoppedAt } = recordingClock

  useEffect(() => {
    if (dictationState === 'idle') {
      publishInlineDictationSession(null)
      return
    }
    const sync = (): void => {
      const scopeKey = readActiveComposerScopeKey(keptRef)
      publishInlineDictationSession(
        scopeKey
          ? {
              scopeKey,
              captureLive,
              recordingStartedAt,
              recordingStoppedAt,
              failure,
              queued,
              cleaning,
              recordingKey
            }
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
    recordingStoppedAt,
    failure,
    queued,
    cleaning,
    recordingKey
  ])

  useEffect(() => () => publishInlineDictationSession(null), [])

  return { recordingStartedAt, recordingStoppedAt }
}
