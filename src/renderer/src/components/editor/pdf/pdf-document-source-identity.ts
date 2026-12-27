export type PdfViewerSource = { content: string; src?: string; byteSize?: number }

export function canReusePdfDocument(
  previous: PdfViewerSource | null,
  next: PdfViewerSource,
  hasSession: boolean
): boolean {
  return Boolean(
    hasSession &&
    previous &&
    previous.src === next.src &&
    previous.byteSize === next.byteSize &&
    previous.content === next.content
  )
}
