import { e2eConfig } from '@/app-shell/startup/e2e-config'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import {
  DEFAULT_DICTATION_METER,
  dictationMeterStatesEqual,
  type DictationMeterState
} from '../../../../shared/speech/dictation/dictation-audio-meter'

const dictationMeterStore = createStore<DictationMeterState>(() => DEFAULT_DICTATION_METER)

export function publishDictationMeter(meter: DictationMeterState): void {
  if (!dictationMeterStatesEqual(dictationMeterStore.getState(), meter)) {
    dictationMeterStore.setState(meter, true)
  }
}

export function resetDictationMeter(): void {
  dictationMeterStore.setState(DEFAULT_DICTATION_METER, true)
}

/** Calls `listener` with every new meter reading; returns an unsubscribe. */
export function subscribeDictationMeter(
  listener: (meter: DictationMeterState) => void
): () => void {
  return dictationMeterStore.subscribe(listener)
}

export function useDictationMeter(): DictationMeterState {
  return useStore(dictationMeterStore, (state) => state)
}

if (e2eConfig.exposeStore && typeof window !== 'undefined') {
  const testWindow = window as unknown as Record<string, unknown>
  testWindow.__dictationMeterE2E = { publish: publishDictationMeter }
}
