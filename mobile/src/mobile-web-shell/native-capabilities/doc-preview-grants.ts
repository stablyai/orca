import type {
  MobileDocPreviewRequest,
  MobileDocPreviewResponse
} from '../../../modules/orca-mobile-web-shell/src/doc-preview'
import {
  isMobileDocPreviewPath,
  isMobileHtmlPath,
  type MobileDocPreviewSource
} from '../bridge/native-capabilities/bridge-doc-preview-verb'
import { isDocPreviewGrantId } from '../../../../src/shared/document-preview/doc-preview-scheme'

export function encodeMobileDocPreviewEntry(path: string): string | null {
  if (!isMobileHtmlPath(path)) {
    return null
  }
  try {
    const encoded = path.split('/').map(encodeURIComponent).join('/')
    // Both native parsers cap the full URL at 8 KiB. Android uses the longer origin.
    const originLength = 'https://'.length + 32 + '.orca-mobile-preview.invalid/'.length
    return originLength + encoded.length <= 8192 ? encoded : null
  } catch {
    return null
  }
}

export function createMobileDocPreviewGrants() {
  let active: { id: string; source: MobileDocPreviewSource; lifetime: AbortController } | null =
    null
  return {
    open(grantId: string, source: MobileDocPreviewSource): boolean {
      if (!isDocPreviewGrantId(grantId) || active || !isMobileHtmlPath(source.entryRelativePath)) {
        return false
      }
      active = { id: grantId, source, lifetime: new AbortController() }
      return true
    },
    close(grantId: string): void {
      if (active?.id === grantId) {
        const { lifetime } = active
        active = null
        lifetime.abort()
      }
    },
    async read(
      request: MobileDocPreviewRequest,
      serve: (
        source: MobileDocPreviewSource,
        implicitRoot: string | null,
        signal: AbortSignal
      ) => Promise<MobileDocPreviewResponse | null>,
      signal?: AbortSignal
    ): Promise<MobileDocPreviewResponse | null> {
      if (active?.id !== request.grantId || !isMobileDocPreviewPath(request.relativePath)) {
        return null
      }
      const { source, lifetime } = active
      const entry = source.entryRelativePath
      const entryDirectory = entry.slice(0, Math.max(0, entry.lastIndexOf('/')))
      if (
        request.relativePath !== entry &&
        !source.allowWorkspaceResources &&
        (!entryDirectory || !request.relativePath.startsWith(`${entryDirectory}/`))
      ) {
        return null
      }
      const readSignal = signal ?? lifetime.signal
      if (lifetime.signal.aborted || readSignal.aborted) {
        return null
      }
      if (!signal) {
        const response = await serve(source, entryDirectory || null, readSignal)
        return lifetime.signal.aborted ? null : response
      }
      const read = new AbortController()
      const abort = () => read.abort()
      signal.addEventListener('abort', abort, { once: true })
      lifetime.signal.addEventListener('abort', abort, { once: true })
      try {
        const response = await serve(source, entryDirectory || null, read.signal)
        return read.signal.aborted ? null : response
      } finally {
        signal.removeEventListener('abort', abort)
        lifetime.signal.removeEventListener('abort', abort)
      }
    }
  }
}
