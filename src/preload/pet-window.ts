import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { PetWindowHost, PetWindowPresentation } from '../shared/pets/pet-window-types'

const petWindowHost: PetWindowHost = {
  getPresentation: () => ipcRenderer.invoke('petWindow:getPresentation'),
  onPresentation: (listener) => {
    const deliver = (_event: IpcRendererEvent, presentation: PetWindowPresentation): void =>
      listener(presentation)
    ipcRenderer.on('petWindow:presentation', deliver)
    return () => ipcRenderer.off('petWindow:presentation', deliver)
  },
  fit: (size) => ipcRenderer.invoke('petWindow:fit', size),
  drag: (grabbed) => ipcRenderer.invoke('petWindow:drag', grabbed),
  endDrag: () => ipcRenderer.invoke('petWindow:endDrag'),
  openOrca: () => ipcRenderer.invoke('petWindow:openOrca'),
  openMenu: () => ipcRenderer.invoke('petWindow:openMenu')
}

contextBridge.exposeInMainWorld('petWindowHost', petWindowHost)
// The shared sprite loader reads pets through window.api; main serves only pets it was told to show.
contextBridge.exposeInMainWorld('api', {
  pet: {
    read: (id: string): Promise<ArrayBuffer | null> => ipcRenderer.invoke('petWindow:readPet', id)
  }
})
