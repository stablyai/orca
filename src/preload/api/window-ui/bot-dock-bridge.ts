import { ipcRenderer } from 'electron'
import type {
  BotDockAnswer,
  BotDockOpenRequest,
  BotDockPictures,
  BotDockSnapshot
} from '../../../shared/bots/bot-dock-snapshot'
import type { BotDockApi } from './bot-dock-api'

function listen<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

export const botDockApi = {
  open: (): Promise<void> => ipcRenderer.invoke('botDock:open'),
  close: (): Promise<void> => ipcRenderer.invoke('botDock:close'),
  publishSnapshot: (snapshot: BotDockSnapshot): Promise<void> =>
    ipcRenderer.invoke('botDock:publishSnapshot', snapshot),
  publishPictures: (pictures: BotDockPictures): Promise<void> =>
    ipcRenderer.invoke('botDock:publishPictures', pictures),
  onOpenBot: (callback: (request: BotDockOpenRequest) => void): (() => void) =>
    listen('ui:openBotFromDock', callback),
  requestSnapshot: (): Promise<void> => ipcRenderer.invoke('botDock:requestSnapshot'),
  onSnapshot: (callback: (snapshot: BotDockSnapshot) => void): (() => void) =>
    listen('botDock:snapshot', callback),
  onPictures: (callback: (pictures: BotDockPictures) => void): (() => void) =>
    listen('botDock:pictures', callback),
  setExpanded: (expanded: boolean): Promise<void> =>
    ipcRenderer.invoke('botDock:setExpanded', expanded),
  openBot: (request: BotDockOpenRequest): Promise<void> =>
    ipcRenderer.invoke('botDock:openBot', request),
  supported: (): Promise<boolean> => ipcRenderer.invoke('botDock:supported'),
  answer: (answer: BotDockAnswer): Promise<void> => ipcRenderer.invoke('botDock:answer', answer),
  onAnswer: (callback: (answer: BotDockAnswer) => void): (() => void) =>
    listen('ui:answerFromDock', callback)
} satisfies BotDockApi
