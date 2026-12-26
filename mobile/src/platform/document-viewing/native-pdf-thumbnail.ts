import { Paths, File as FsFile } from 'expo-file-system'
import { renderPdfThumbnail } from '../../../modules/orca-mobile-web-shell/src/index'
import { downloadMobileFileMedia } from '../../files/media/mobile-file-media-download'
import { pdfThumbnailParamsSchema } from '../../mobile-web-shell/bridge/native-capabilities/bridge-pdf-verbs'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { cacheFileSink } from '../host-file-handoff/native-host-file-handoff'
import { discardUnreturnedMediaFile } from '../media-picking/native-media-device'

const PDF_THUMBNAIL_WIDTH_PX = 400

// Draws a workspace PDF's first page for a chat tile; the download is deleted once drawn.
// ponytail: downloads the whole PDF for one page; pages cache the result, add a host-side page read if big PDFs make tiles slow.
async function renderWorkspacePdfThumbnail(
  client: RpcClient | null,
  params: unknown,
  signal: AbortSignal
): Promise<{ jpegBase64: string }> {
  if (!client) {
    throw new Error('no desktop connection to download the PDF from')
  }
  const { worktreeId, relativePath, executionHost } = pdfThumbnailParamsSchema.parse(params)
  const file = new FsFile(
    Paths.cache,
    `orca-pdf-thumbnail-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`
  )
  try {
    await downloadMobileFileMedia(
      executionHost ? scopeRpcClientToExecutionHost(client, executionHost) : client,
      { worktreeId, relativePath },
      cacheFileSink(file),
      signal,
      () => {}
    )
    return { jpegBase64: await renderPdfThumbnail(file.uri, PDF_THUMBNAIL_WIDTH_PX) }
  } finally {
    discardUnreturnedMediaFile(file)
  }
}

/** Leaving or backgrounding the page drops its downloads; a tile that mounts later asks again. */
export function createNativePdfThumbnailer(readClient: () => RpcClient | null) {
  let downloads = new AbortController()
  return {
    serve: (params: unknown) => renderWorkspacePdfThumbnail(readClient(), params, downloads.signal),
    dispose: () => {
      downloads.abort()
      downloads = new AbortController()
    }
  }
}
