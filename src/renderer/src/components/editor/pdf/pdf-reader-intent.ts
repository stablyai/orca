type PdfViewIdentity = string

const mounted = new Map<PdfViewIdentity, number>()
let current: { candidates: Set<PdfViewIdentity>; moved: Set<PdfViewIdentity> } | null = null

function viewKey(fileId: string, viewStateId: string): PdfViewIdentity {
  return JSON.stringify([fileId, viewStateId])
}

export function registerPdfReader(fileId: string, viewStateId: string): () => void {
  const key = viewKey(fileId, viewStateId)
  mounted.set(key, (mounted.get(key) ?? 0) + 1)
  return () => {
    const remaining = (mounted.get(key) ?? 1) - 1
    if (remaining === 0) {
      mounted.delete(key)
    } else {
      mounted.set(key, remaining)
    }
  }
}

export function recordPdfReaderMovement(fileId: string, viewStateId: string): void {
  const key = viewKey(fileId, viewStateId)
  if (current?.candidates.has(key)) {
    current.moved.add(key)
  }
}

export function beginPdfReaderIntent() {
  const intent = { candidates: new Set(mounted.keys()), moved: new Set<PdfViewIdentity>() }
  current = intent
  return {
    hasMoved: (fileId: string, viewStateId: string) =>
      intent.moved.has(viewKey(fileId, viewStateId)),
    dispose: () => {
      if (current === intent) {
        current = null
      }
    }
  }
}

export type PdfReaderIntent = ReturnType<typeof beginPdfReaderIntent>
