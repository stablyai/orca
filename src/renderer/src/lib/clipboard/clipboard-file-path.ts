import { formatHostFilePath } from '../../../../shared/file-access/clipboard-file-path'
import {
  isLocalPathOpenBlocked,
  type LocalPathOpenOwner
} from '../files/os-open/local-path-open-guard'
import { getRendererAppPlatform } from '../../app-shell/platform/renderer-app-platform'
import { isWebClientLocation } from '../../app-shell/platform/web-client-location'

export function formatClipboardFilePath(filePath: string, owner: LocalPathOpenOwner): string {
  return formatHostFilePath(filePath, {
    platform: getRendererAppPlatform(),
    webClient: isWebClientLocation(),
    localOpenable: !isLocalPathOpenBlocked(owner)
  })
}
