// Words for the Hotel's states and reasons; each literal key is picked up by the localization catalog.
import type { Translate } from '@/i18n/use-translate'
import type { HotelState, HotelStateReason } from './model/hotel-residents'

export const HOTEL_STATE_ORDER: readonly HotelState[] = [
  'needs-you',
  'working',
  'waiting-external',
  'idle',
  'unknown'
]

export function hotelStateLabel(t: Translate, state: HotelState): string {
  switch (state) {
    case 'working':
      return t('hotel.state.working', 'Working')
    case 'needs-you':
      return t('hotel.state.needsYou', 'Needs you')
    case 'waiting-external':
      return t('hotel.state.waitingExternal', 'Waiting externally')
    case 'idle':
      return t('hotel.state.idle', 'Idle')
    case 'unknown':
      return t('hotel.state.unknown', 'Unknown')
  }
}

export function hotelReasonLabel(t: Translate, reason: HotelStateReason): string {
  switch (reason) {
    case 'working':
      return t('hotel.reason.working', 'Working on its turn.')
    case 'background-work':
      return t('hotel.reason.backgroundWork', 'Its turn is running work in the background.')
    case 'background-wait':
      return t(
        'hotel.reason.backgroundWait',
        'Its turn is over; it is waiting on background work it started.'
      )
    case 'awaiting-input':
      return t('hotel.reason.awaitingInput', 'Waiting for your answer or approval.')
    case 'blocked':
      return t('hotel.reason.blocked', 'Stuck until you step in, for example to sign in.')
    case 'finished-turn':
      return t('hotel.reason.finishedTurn', 'Finished its turn; the session is still open.')
    case 'stale':
      return t('hotel.reason.stale', 'No recent updates, so its state is unknown.')
    case 'disconnected':
      return t(
        'hotel.reason.disconnected',
        'Its computer is not answering; this is the last reliable sighting.'
      )
    case 'not-live':
      return t(
        'hotel.reason.notLive',
        'Its session is not confirmed running, so its state is unknown.'
      )
    case 'unconfirmed':
      return t('hotel.reason.unconfirmed', 'Restored after a restart and not yet confirmed live.')
    case 'title-only':
      return t('hotel.reason.titleOnly', 'Seen only through its terminal title.')
    case 'not-observed':
      return t('hotel.reason.notObserved', 'Not observed.')
  }
}
