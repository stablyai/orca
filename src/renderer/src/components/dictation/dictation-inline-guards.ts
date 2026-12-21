import type { RefObject } from 'react'
import type { DictationState } from '../../../../shared/speech/speech-types'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { DictationInsertionTarget } from './dictation-insertion-target'
import type { DictationKeptRecording } from './dictation-kept-recording'
import { showDictationDisabledToast, showDictationNoModelToast } from './dictation-toasts'
import {
  captureDictationInsertionTarget,
  resolveReadyDictationInsertionTarget
} from './dictation-inline-store'

export type DictationHoldOwnership = {
  claim: (holdId?: number) => void
  owns: (holdId?: number) => boolean
  release: (holdId?: number) => void
  clear: () => void
}

/** Binds pointer hold-to-talk releases to the initiating start request across readiness and run lifetime. */
export function createDictationHoldOwnership(): DictationHoldOwnership {
  let activeHoldId: number | null = null
  return {
    claim: (holdId) => {
      activeHoldId = holdId ?? null
    },
    owns: (holdId) => holdId === undefined || activeHoldId === holdId,
    release: (holdId) => {
      if (activeHoldId === (holdId ?? null)) {
        activeHoldId = null
      }
    },
    clear: () => {
      activeHoldId = null
    }
  }
}

let cleanupHeldEnterSwallow: (() => void) | null = null

/** Consumes repeats of an inline-bar plain Enter through keyup, even if the bar unmounts into the editor. */
export function swallowHeldPlainEnterUntilKeyUp(): void {
  cleanupHeldEnterSwallow?.()
  const stop = (): void => {
    cleanupHeldEnterSwallow = null
    removeAppKeyListener('keydown', onKeyDown)
    removeAppKeyListener('keyup', onKeyUp)
    window.removeEventListener('blur', stop)
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter') {
      return
    }
    if (!event.repeat) {
      stop()
      return
    }
    if (
      event.shiftKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      isImeOwnedKeyboardEvent(event)
    ) {
      return
    }
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  const onKeyUp = (event: KeyboardEvent): void => {
    if (event.key === 'Enter') {
      stop()
    }
  }
  cleanupHeldEnterSwallow = stop
  addAppKeyListener('keydown', onKeyDown, { first: true })
  addAppKeyListener('keyup', onKeyUp)
  window.addEventListener('blur', stop)
}

export function resetDictationInlineGuards(): void {
  cleanupHeldEnterSwallow?.()
}

/** Validates voice settings, binds hold ownership, awaits model readiness, and revalidates inherited targets. */
export async function prepareDictationStart<
  TVoice extends { sttModel?: string; enabled?: boolean },
  TContext
>(args: {
  voice: TVoice | undefined
  holdId?: number
  holdOwner: DictationHoldOwnership
  canStart: () => boolean
  getPhase: () => DictationState
  keptRef: RefObject<DictationKeptRecording | null>
  captureContext: () => TContext
  readyToRecord: (voice: TVoice) => Promise<boolean>
}): Promise<{
  modelId: string
  context: TContext
  insertionTarget: DictationInsertionTarget | null
} | null> {
  if (!args.canStart()) {
    return null
  }
  const { voice } = args
  const modelId = voice?.sttModel
  if (!modelId) {
    showDictationNoModelToast()
    return null
  }
  if (!voice.enabled) {
    showDictationDisabledToast()
    return null
  }
  args.holdOwner.claim(args.holdId)
  const initialTarget = captureDictationInsertionTarget(args.getPhase(), args.keptRef)
  const context = args.captureContext()
  if (!(await args.readyToRecord(voice)) || !args.canStart() || !args.holdOwner.owns(args.holdId)) {
    args.holdOwner.release(args.holdId)
    return null
  }
  return {
    modelId,
    context,
    insertionTarget: resolveReadyDictationInsertionTarget(
      initialTarget,
      args.getPhase(),
      args.keptRef
    )
  }
}
