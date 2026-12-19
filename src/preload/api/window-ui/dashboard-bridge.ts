import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type {
  DashboardRevealAgentArgs,
  DashboardSnapshot
} from '../../../shared/agent-status/presentation/dashboard-snapshot'
import type { DashboardAppTheme } from '../../../shared/plugins/appearance/dashboard-app-theme'
import type { PreloadApi } from '../../api-types'

export const dashboardApi = {
  openPopout: (): Promise<void> => ipcRenderer.invoke('dashboardPopout:open'),

  publishSnapshot: (snapshot: DashboardSnapshot): Promise<void> =>
    ipcRenderer.invoke('dashboard:publishSnapshot', snapshot),
  publishAppTheme: (selection: DashboardAppTheme | null): Promise<void> =>
    ipcRenderer.invoke('dashboard:publishAppTheme', selection),
  onAppTheme: (callback: (selection: DashboardAppTheme | null) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, selection: DashboardAppTheme | null) =>
      callback(selection)
    ipcRenderer.on('dashboard:appTheme', listener)
    return () => ipcRenderer.removeListener('dashboard:appTheme', listener)
  },
  getPopoutOpen: (): Promise<boolean> => ipcRenderer.invoke('dashboard:getPopoutOpen'),
  onPopoutOpenChanged: (callback: (open: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, open: boolean): void => callback(open)
    return subscribeToIpc('dashboard:popoutOpenChanged', listener)
  },
  onSnapshotRequested: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    return subscribeToIpc('dashboard:snapshotRequested', listener)
  },
  onRevealAgent: (callback: (args: DashboardRevealAgentArgs) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, args: DashboardRevealAgentArgs): void =>
      callback(args)
    return subscribeToIpc('ui:revealDashboardAgent', listener)
  },
  onAckAgent: (callback: (paneKey: string, intent: 'view' | 'explicit') => void): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      ack: { paneKey: string; intent: 'view' | 'explicit' }
    ): void => callback(ack.paneKey, ack.intent)
    return subscribeToIpc('ui:ackDashboardAgent', listener)
  },

  requestSnapshot: (): Promise<void> => ipcRenderer.invoke('dashboard:requestSnapshot'),
  onSnapshot: (callback: (snapshot: DashboardSnapshot) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: DashboardSnapshot): void =>
      callback(snapshot)
    return subscribeToIpc('dashboard:snapshot', listener)
  },
  revealAgent: (args: DashboardRevealAgentArgs): Promise<void> =>
    ipcRenderer.invoke('dashboardPopout:revealAgent', args),
  ackAgent: (paneKey: string, intent: 'view' | 'explicit'): Promise<void> =>
    ipcRenderer.invoke('dashboardPopout:ackAgent', { paneKey, intent })
} satisfies PreloadApi['dashboard']
