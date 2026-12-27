import { sliceAtCodeUnitLimit } from '../../../../src/shared/text/surrogate-safe-text-slice'
import {
  BRIDGE_MEDIA_NAME_MAX_CHARS,
  mediaMimeSchema
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'

export type PickedAsset = {
  readonly uri: string
  readonly mimeType?: string | null
  readonly width?: number
  readonly height?: number
  readonly name?: string | null
  readonly fileName?: string | null
}

// Senders may add parameters or send junk; one mime the reply schema refuses would lose the whole reply.
export function pickedMime(asset: PickedAsset): string {
  const mime = mediaMimeSchema.safeParse(asset.mimeType?.split(';')[0]?.trim())
  return mime.success ? mime.data : 'application/octet-stream'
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
