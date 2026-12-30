import { defineMethod } from '../../core'
import { LinkPreviewGetParams } from '../../../../../shared/rpc-contract/link-preview/link-preview-params'
import { getLinkPreview, getLinkPreviewImage } from '../../../../link-preview/link-preview'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const LINK_PREVIEW_METHODS = [
  defineMethod({
    name: 'linkPreview.get',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LinkPreviewGetParams,
    handler: async (params): Promise<RpcResultByMethod['linkPreview.get']> =>
      getLinkPreview({ url: params.url })
  }),
  defineMethod({
    name: 'linkPreview.image',
    permission: 'workspace',
    share: 'not-shared',
    // The phone's shell has no network: the host that served the page fetches a Markdown file's remote images.
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: LinkPreviewGetParams,
    handler: async ({ url }) => ({ dataUri: await getLinkPreviewImage(url) })
  })
]
