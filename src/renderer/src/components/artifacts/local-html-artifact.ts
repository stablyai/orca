import {
  artifactWriteFits,
  type ArtifactWriteRequest
} from '../../../../shared/artifacts/artifacts'
import { bundleHtmlAssets } from './html-artifact-assets'
import type { PreparedArtifactRequest } from './artifact-publish-flow'
import { translate } from '@/i18n/i18n'

function originalOnly(request: ArtifactWriteRequest): PreparedArtifactRequest {
  return {
    request,
    notice: translate(
      'auto.components.artifacts.ArtifactPublishButton.bundleTooLarge',
      'The prepared copy exceeds the size limit. You can share the original HTML without added files or a public folder. Some styles, scripts or media may be missing.'
    ),
    assetReview: { originalOnly: true }
  }
}

export async function prepareLocalHtmlArtifact(
  request: ArtifactWriteRequest,
  documentPath: string,
  read = window.api.fs.readArtifactAsset
): Promise<ArtifactWriteRequest | PreparedArtifactRequest> {
  const { content, included, omitted, applyBase } = await bundleHtmlAssets(
    request.content,
    request.fileName,
    (relativePath, maxBytes) => read({ documentPath, relativePath, maxBytes })
  )
  const prepared = { ...request, content }
  if (!artifactWriteFits(prepared)) {
    return originalOnly(request)
  }
  if (!applyBase && !included.size && !omitted.size) {
    return prepared
  }
  const lines: string[] = []
  if (omitted.size) {
    lines.push(
      translate(
        'auto.components.artifacts.ArtifactPublishButton.skippedAssets',
        'Not included. Some links or media may fail'
      ),
      ...omitted
    )
  }
  if (included.size) {
    lines.push(
      translate(
        'auto.components.artifacts.ArtifactPublishButton.publicAssets',
        'These local files will also be public'
      ),
      ...included
    )
  }
  lines.push(
    translate(
      'auto.components.artifacts.ArtifactPublishButton.dynamicAssets',
      'Only static references are checked. The total limit is 10 MiB.'
    )
  )
  return {
    request: prepared,
    notice: lines.join('\n'),
    assetReview: {
      applyBase:
        applyBase &&
        (async (base) => {
          try {
            const revised = { ...request, content: await applyBase(base) }
            return artifactWriteFits(revised) ? revised : originalOnly(request)
          } catch (error) {
            if (error instanceof RangeError) {
              return originalOnly(request)
            }
            throw error
          }
        })
    }
  }
}
