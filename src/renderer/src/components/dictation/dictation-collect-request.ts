import {
  focusedDictationComposer,
  followDictationDraft,
  type DictationComposerTarget
} from './dictation-composer-registry'
import { dispatchDictationControl } from './dictation-control-events'

type CollectRequest = {
  collect: (text: string) => void
  claimed: DictationComposerTarget | null
}
let collectRequest: CollectRequest | null = null

/** Starts dictation on the focused composer, handing its words to `collect`; null if it didn't start. */
export function startCollectedDictation(
  collect: (text: string) => void
): DictationComposerTarget | null {
  const request: CollectRequest = { collect, claimed: null }
  collectRequest = request
  try {
    // The controller reads the target before its first await, so the request can't outlive this.
    dispatchDictationControl('start')
  } finally {
    collectRequest = null
  }
  return request.claimed
}

/** The starting session's target when a call asked for its words; undefined for any other start. */
export function claimForCollector(): DictationComposerTarget | null | undefined {
  if (!collectRequest) {
    return undefined
  }
  const composer = focusedDictationComposer()
  collectRequest.claimed = composer && { ...composer, collect: collectRequest.collect }
  if (collectRequest.claimed) {
    followDictationDraft(collectRequest.claimed)
  }
  return collectRequest.claimed
}
