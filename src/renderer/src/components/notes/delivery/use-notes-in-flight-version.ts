import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import {
  getNotesInFlightVersion,
  subscribeToNotesInFlight
} from '@/store/slices/diff-comments/notes-send-in-flight'

export function useNotesInFlightVersion(): number {
  return useAppViewExternalStore(
    subscribeToNotesInFlight,
    getNotesInFlightVersion,
    getNotesInFlightVersion
  )
}
