import { contextBridge, ipcRenderer } from 'electron'
import type { AgentPopup, AgentPopupHost } from '../shared/notifications/agent-popup'

const host: AgentPopupHost = {
  subscribe: (listener) => {
    ipcRenderer.on('agentPopups:cards', (_, cards: AgentPopup[], revision: number) =>
      listener(cards, revision)
    )
  },
  fit: (revision, height) => ipcRenderer.send('agentPopups:fit', revision, height),
  open: (id) => ipcRenderer.send('agentPopups:open', id),
  dismiss: (id) => ipcRenderer.send('agentPopups:dismiss', id)
}

contextBridge.exposeInMainWorld('agentPopups', host)
