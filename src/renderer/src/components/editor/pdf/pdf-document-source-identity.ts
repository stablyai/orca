export type PdfViewerSource = { content: string; src?: string; byteSize?: number }

export function canReusePdfDocument(
  previous: PdfViewerSource | null,
  next: PdfViewerSource,
  hasSession: boolean
): boolean {
  return Boolean(
    hasSession && !next.src && previous && !previous.src && previous.content === next.content
  )
}
