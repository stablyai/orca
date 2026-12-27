import { fileURLToPath } from 'node:url'
import { uriListLinks } from '../../../shared/clipboard/clipboard-uri-list'

export function clipboardFilePathsFromUrls(
  urls: readonly string[],
  platform: NodeJS.Platform
): string[] {
  if (urls.some((url) => !url.startsWith('file://') || url.startsWith('file:///.file/id='))) {
    return []
  }
  const paths = urls.map((url) => fileURLToPath(url, { windows: platform === 'win32' }))
  return paths.some((path) => path.includes('\0')) ? [] : paths
}

export function clipboardFilePathsFromUriList(buffer: Buffer, platform: NodeJS.Platform): string[] {
  if (buffer.byteLength > 256 * 1024) {
    return []
  }
  return clipboardFilePathsFromUrls(uriListLinks(buffer.toString('utf8')), platform)
}
