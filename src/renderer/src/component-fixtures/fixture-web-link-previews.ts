import type { LinkPreview, LinkPreviewResult } from '#shared/browser/link-preview'

/** Answers every web link preview this computer is asked for with `preview`. */
export function answerWebLinkPreviews(preview: LinkPreview): void {
  const { runtime } = window.api
  const call = runtime.call.bind(runtime)
  const result: LinkPreviewResult = { kind: 'page', preview }
  Reflect.set(runtime, 'call', async (request: Parameters<typeof call>[0]) =>
    request.method === 'linkPreview.get' ? { ok: true, result } : call(request)
  )
}
