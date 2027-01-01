import { ipcRenderer } from 'electron'
import {
  BACKEND_AWAY_CHANGED,
  BACKEND_AWAY_READ,
  BACKEND_AWAY_RETRY
} from '#shared/backend/backend-service-constants'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { OrcaAwayApi } from './orca-away-api'

export const orcaAwayApi: OrcaAwayApi = {
  readSince: () => ipcRenderer.invoke(BACKEND_AWAY_READ),
  onSinceChanged: (callback) =>
    subscribeToIpc(BACKEND_AWAY_CHANGED, (_event, since: number | null) => callback(since)),
  retry: () => ipcRenderer.invoke(BACKEND_AWAY_RETRY)
}
