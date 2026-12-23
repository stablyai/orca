import { escapeWindowsDeviceName } from '../../../../shared/browser/downloads/browser-download-filename'

const LOCAL_FILENAME_REPLACEMENT_CHARS = new Set(['<', '>', ':', '"', '/', '\\', '|', '?', '*'])

export function sanitizeLocalDownloadFilename(
  remoteBasename: string,
  platform: NodeJS.Platform = process.platform
): string {
  const sanitized = Array.from(remoteBasename, (char) =>
    char.charCodeAt(0) < 32 || LOCAL_FILENAME_REPLACEMENT_CHARS.has(char) ? '_' : char
  )
    .join('')
    .replace(/[. ]+$/g, '')
  return sanitized ? escapeWindowsDeviceName(sanitized, platform) : 'download'
}
