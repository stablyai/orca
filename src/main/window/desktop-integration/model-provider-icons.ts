import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { nativeImage } from 'electron'
import { readPngDimensions } from '../../../shared/file-preview/raster-image-dimensions'
import {
  LOCAL_MODEL_PROVIDER_ICON_IDS,
  type LocalModelProviderIcons
} from '../../../shared/native-chat/input/session-options/model-provider-icons'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'

const MAX_PROVIDER_ICON_BYTES = 256 * 1024
const MAX_PROVIDER_ICON_SIDE = 512

async function readProviderIcon(path: string): Promise<string | null> {
  const file = await stat(path).catch(() => null)
  if (!file?.isFile() || file.size > MAX_PROVIDER_ICON_BYTES) {
    return null
  }
  const bytes = await readFile(path).catch(() => null)
  if (!bytes || bytes.length > MAX_PROVIDER_ICON_BYTES) {
    return null
  }
  const size = readPngDimensions(bytes)
  if (!size || size.width !== size.height || size.width > MAX_PROVIDER_ICON_SIDE) {
    return null
  }
  const image = nativeImage.createFromBuffer(bytes)
  return image.isEmpty() ? null : image.resize({ width: 48 }).toDataURL()
}

export async function readModelProviderIcons(): Promise<LocalModelProviderIcons> {
  const root = join(getCanonicalUserDataPath(), 'model-provider-icons')
  const icons: LocalModelProviderIcons = {}
  await Promise.all(
    LOCAL_MODEL_PROVIDER_ICON_IDS.map(async (id) => {
      const icon = await readProviderIcon(join(root, `${id}.png`))
      if (icon) {
        icons[id] = icon
      }
    })
  )
  return icons
}
