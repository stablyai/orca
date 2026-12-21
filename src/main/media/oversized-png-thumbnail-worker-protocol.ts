export type OversizedPngThumbnailWorkerRequest = {
  id: number
  filePath: string
  maxWidth: number
  maxHeight: number
  maxFileBytes: number
}

export type OversizedPngThumbnailWorkerResponse =
  | {
      id: number
      ok: true
      result: {
        width: number
        height: number
        bytes: Uint8Array
      } | null
    }
  | {
      id: number
      ok: false
      error: string
    }
