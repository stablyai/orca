import { sliceAtCodeUnitLimit } from '../../../../src/shared/text/surrogate-safe-text-slice'
import { BRIDGE_MEDIA_NAME_MAX_CHARS } from '../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'

// What a native picker hands back, and the small rules for reading names and kinds off it.
export type PickedAsset = {
  readonly uri: string
  readonly mimeType?: string | null
  readonly width?: number
  readonly height?: number
  readonly name?: string | null
  readonly fileName?: string | null
  readonly type?: string | null
}

export type PickerResult = {
  readonly canceled: boolean
  readonly assets?: readonly PickedAsset[] | null
}

export function isVideoAsset(asset: PickedAsset): boolean {
  return asset.type === 'video' || asset.mimeType?.startsWith('video/') === true
}

export function pickedName(asset: PickedAsset): string | null {
  const name = (asset.name ?? asset.fileName ?? '').trim()
  if (name.length === 0) {
    return null
  }
  if (name.length <= BRIDGE_MEDIA_NAME_MAX_CHARS) {
    return name
  }
  // Keep a short extension because agents infer file type from it.
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : ''
  return sliceAtCodeUnitLimit(name, BRIDGE_MEDIA_NAME_MAX_CHARS - extension.length) + extension
}

export function readAssets(result: PickerResult): readonly PickedAsset[] {
  return result.canceled ? [] : (result.assets ?? [])
}
