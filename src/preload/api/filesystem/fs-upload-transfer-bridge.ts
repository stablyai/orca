import { ipcRenderer } from 'electron'

export const fsUploadTransferApi = {
  onUploadProgress: (
    callback: (progress: {
      uploadId: string
      sentBytes: number
      totalBytes: number
      fileSequence?: number
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { uploadId: string; sentBytes: number; totalBytes: number; fileSequence?: number }
    ) => callback(data)
    ipcRenderer.on('fs:uploadProgress', listener)
    return () => ipcRenderer.removeListener('fs:uploadProgress', listener)
  },
  cancelRuntimeUpload: (args: { uploadId: string }): Promise<void> =>
    ipcRenderer.invoke('fs:cancelRuntimeUpload', args),
  releaseRuntimeUpload: (args: { uploadId: string }): Promise<void> =>
    ipcRenderer.invoke('fs:releaseRuntimeUpload', args)
}
