import { ipcRenderer, type IpcRendererEvent } from 'electron'
import type { PetWindowAction, PetWindowPresentation } from '../../../shared/pets/pet-window-types'
import type { PreloadApi } from '../../api-types'

export const petWindowApi = {
  isSupported: (): Promise<boolean> => ipcRenderer.invoke('petWindow:isSupported'),
  present: (presentation: PetWindowPresentation | null): Promise<void> =>
    ipcRenderer.invoke('petWindow:present', presentation),
  onAction: (listener: (action: PetWindowAction) => void): (() => void) => {
    const deliver = (_event: IpcRendererEvent, action: PetWindowAction): void => listener(action)
    ipcRenderer.on('petWindow:action', deliver)
    return () => ipcRenderer.off('petWindow:action', deliver)
  }
} satisfies PreloadApi['petWindow']
