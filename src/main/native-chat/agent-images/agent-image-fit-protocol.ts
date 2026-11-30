export type AgentImageFitRequest = {
  id: number
  bytes: Uint8Array<ArrayBuffer>
}

export type AgentImageFitResponse =
  | { id: number; ok: true; bytes: Uint8Array | null }
  | { id: number; ok: false; error: string }
