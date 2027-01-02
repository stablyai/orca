import { beginLinkOpenRequest, subscribeLinkOpenRequests } from '@/lib/links/link-open-request'
type PdfViewIdentity = string

const mounted = new Map<PdfViewIdentity, number>()
let current: {
  candidates: Set<PdfViewIdentity>
  moved: Set<PdfViewIdentity>
  isCurrent: () => boolean
} | null = null

function activeIntent() {
  if (current && !current.isCurrent()) {
    current = null
  }
  return current
}

function viewKey(fileId: string, viewStateId: string): PdfViewIdentity {
  return JSON.stringify([fileId, viewStateId])
}

export function registerPdfReader(fileId: string, viewStateId: string): () => void {
  const key = viewKey(fileId, viewStateId)
  mounted.set(key, (mounted.get(key) ?? 0) + 1)
  activeIntent()?.candidates.add(key)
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
  const intent = activeIntent()
  if (intent?.candidates.has(key)) {
    intent.moved.add(key)
  }
}

export function beginPdfReaderIntent(isCurrent: () => boolean = () => true, cleanup?: () => void) {
  const intent = {
    candidates: new Set(mounted.keys()),
    moved: new Set<PdfViewIdentity>(),
    isCurrent
  }
  current = intent
  let skipNext = false
  let release = cleanup
  const stop = cleanup
    ? subscribeLinkOpenRequests(() => {
        if (skipNext) {
          skipNext = false
        } else {
          dispose()
        }
      })
    : undefined
  const dispose = (): void => {
    if (current === intent) {
      current = null
    }
    stop?.()
    if (cleanup && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', dispose)
    }
    const callback = release
    release = undefined
    callback?.()
  }
  if (cleanup && typeof window !== 'undefined') {
    window.addEventListener('pagehide', dispose, { once: true })
  }
  return {
    prepareNestedTurn: () => {
      skipNext = true
    },
    transferCleanup: () => {
      release = undefined
    },
    setCurrent: (check: () => boolean) => {
      intent.isCurrent = check
    },
    hasMoved: (fileId: string, viewStateId: string) =>
      intent.moved.has(viewKey(fileId, viewStateId)),
    dispose
  }
}

export type PdfReaderIntent = ReturnType<typeof beginPdfReaderIntent>

/** Starts a file link's turn; a PDF page link also watches whether the reader moves before it opens. */
export function beginPdfFileLinkTurn(link: {
  pdfReaderIntent?: PdfReaderIntent
  pdfPage?: number
}): { isCurrentRequest: () => boolean; pdfReaderIntent: PdfReaderIntent | undefined } {
  const existing = link.pdfReaderIntent
  existing?.prepareNestedTurn()
  const isCurrentRequest = beginLinkOpenRequest()
  existing?.setCurrent(isCurrentRequest)
  return {
    isCurrentRequest,
    pdfReaderIntent: existing ?? (link.pdfPage ? beginPdfReaderIntent(isCurrentRequest) : undefined)
  }
}
