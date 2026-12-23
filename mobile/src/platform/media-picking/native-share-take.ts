import {
  BRIDGE_SHARE_TEXT_MAX_CHARS,
  shareTakeParamsSchema,
  type BridgeShare
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'
import type { StagedMedia } from '../../mobile-web-shell/native-capabilities/media-handle-registry'
import type { NativeMediaDeps } from './native-media'
import type { PickedAsset } from './native-picked-asset'

type ShareDeps = Pick<NativeMediaDeps, 'registry' | 'openFile' | 'takeShare'>
type StageOne = (file: PickedAsset) => Promise<StagedMedia[]>

// Stage each file alone until the free handles are used: one the page cannot hold drops that file,
// not the share's text, and a later file takes its handle.
async function stageShared(
  deps: ShareDeps,
  stageOne: StageOne,
  files: readonly PickedAsset[]
): Promise<StagedMedia[]> {
  const room = deps.registry.remainingCapacity()
  const staged: StagedMedia[] = []
  for (const file of files) {
    if (staged.length >= room) {
      break
    }
    try {
      // A copy the sending app never let the shell read is missing (Expo reports no size); skip it.
      if (!(deps.openFile(file.uri).size > 0)) {
        throw new Error('a shared file is missing or empty')
      }
      staged.push(...(await stageOne(file)))
    } catch (error) {
      console.warn('[web-shell-bridge] a shared file could not be staged', error)
    }
  }
  return staged
}

export async function takeNativeShare(
  deps: ShareDeps,
  stageOne: StageOne,
  params: unknown
): Promise<{ share: BridgeShare | null }> {
  shareTakeParamsSchema.parse(params)
  const share = deps.takeShare()
  if (share === null) {
    return { share: null }
  }
  const items = deps.registry.mint(await stageShared(deps, stageOne, share.files))
  return {
    share: {
      text: share.text.slice(0, BRIDGE_SHARE_TEXT_MAX_CHARS),
      items,
      skipped: share.files.length - items.length
    }
  }
}
