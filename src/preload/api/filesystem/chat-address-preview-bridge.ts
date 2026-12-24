import { ipcRenderer } from 'electron'
import type { ChatAddressPreviewApi } from '../../../shared/file-preview/chat-address-preview'

export const chatAddressPreviewApi: ChatAddressPreviewApi = {
  previewAddress: (args) => ipcRenderer.invoke('fs:previewAddress', args),
  releaseAddressPreview: (args) => ipcRenderer.invoke('fs:releaseAddressPreview', args)
}
