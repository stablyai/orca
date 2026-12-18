import type { ArtifactWriteRequest } from '../../../../shared/artifacts/artifacts'
import { bundleHtmlAssets } from './html-artifact-assets'
import {
  ArtifactPublishPreparationError,
  type PreparedArtifactRequest
} from './artifact-publish-flow'
import { translate } from '@/i18n/i18n'

export async function prepareLocalHtmlArtifact(
  request: ArtifactWriteRequest,
  documentPath: string
): Promise<ArtifactWriteRequest | PreparedArtifactRequest> {
  const { content, included, omitted, applyBase } = await bundleHtmlAssets(
    request.content,
    request.fileName,
    (relativePath, maxBytes) =>
      window.api.fs.readArtifactAsset({ documentPath, relativePath, maxBytes })
  )
  const prepared = { ...request, content }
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
            return await applyBase(base)
          } catch (error) {
            if (error instanceof RangeError) {
              throw new ArtifactPublishPreparationError('too-large')
            }
            throw error
          }
        })
    }
  }
}
