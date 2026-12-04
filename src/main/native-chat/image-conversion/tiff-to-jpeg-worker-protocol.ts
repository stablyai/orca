export type TiffToJpegRequest = { id: number; sourcePath: string; outputPath: string }
export type TiffToJpegResponse = { id: number; ok: true } | { id: number; ok: false; error: string }
