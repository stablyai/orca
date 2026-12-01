import { ipcRenderer } from 'electron'
import type {
  TrayAgentPanelAgentTarget,
  TrayAgentPanelMenuAction,
  TrayAgentPanelRevealIntent,
  TrayAgentPanelState,
  TrayAgentPanelWorktreeTarget
} from '../../../shared/tray-agent-panel/tray-agent-panel-ipc'
import type { PreloadApi } from '../../api-types'

export const trayPanelApi = {
  getState: (): Promise<TrayAgentPanelState | null> => ipcRenderer.invoke('trayPanel:getState'),
  onState: (callback: (state: TrayAgentPanelState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: TrayAgentPanelState): void =>
      callback(state)
    ipcRenderer.on('trayPanel:state', listener)
    return () => ipcRenderer.removeListener('trayPanel:state', listener)
  },
  revealAgent: (target: TrayAgentPanelAgentTarget): Promise<void> =>
    ipcRenderer.invoke('trayPanel:revealAgent', target),
  openWorktree: (target: TrayAgentPanelWorktreeTarget): Promise<void> =>
    ipcRenderer.invoke('trayPanel:openWorktree', target),
  setProjectCollapsed: (projectKey: string, collapsed: boolean): Promise<void> =>
    ipcRenderer.invoke('trayPanel:setProjectCollapsed', projectKey, collapsed),
  runMenuAction: (action: TrayAgentPanelMenuAction): Promise<void> =>
    ipcRenderer.invoke('trayPanel:runMenuAction', action),
  reportHeight: (height: number): Promise<void> =>
    ipcRenderer.invoke('trayPanel:reportHeight', height),
  close: (): Promise<void> => ipcRenderer.invoke('trayPanel:close'),
  isOpen: (): Promise<boolean> => ipcRenderer.invoke('trayPanel:isOpen'),
  onOpenChanged: (callback: (open: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, open: boolean): void => callback(open)
    ipcRenderer.on('trayPanel:openChanged', listener)
    return () => ipcRenderer.removeListener('trayPanel:openChanged', listener)
  },
  onReveal: (callback: (intent: TrayAgentPanelRevealIntent) => void): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      intent: TrayAgentPanelRevealIntent
    ): void => callback(intent)
    ipcRenderer.on('ui:trayPanelReveal', listener)
    return () => ipcRenderer.removeListener('ui:trayPanelReveal', listener)
  },
  consumePendingReveal: (): Promise<TrayAgentPanelRevealIntent | null> =>
    ipcRenderer.invoke('ui:consumePendingTrayPanelReveal')
} satisfies PreloadApi['trayPanel']
