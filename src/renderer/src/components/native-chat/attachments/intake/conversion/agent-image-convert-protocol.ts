export type AgentImageConvertRequest = { id: number; bytes: ArrayBuffer }

/** `pages`: a multi-page TIFF, which one JPEG can't carry. */
export type AgentImageConvertResponse =
  | { id: number; ok: true; jpeg: ArrayBuffer }
  | { id: number; ok: false; reason: 'pages' | 'failed'; error: string }
