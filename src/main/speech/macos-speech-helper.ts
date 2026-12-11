import { access } from 'node:fs/promises'
import path from 'node:path'
import { isMacosTahoeOrNewer } from '../window/desktop-integration/macos-tahoe-release'

export async function getMacosSpeechHelperPath(): Promise<string | null> {
  if (process.platform !== 'darwin' || !isMacosTahoeOrNewer()) {
    return null
  }
  const helper = path.join(path.dirname(process.execPath), 'orca-speech')
  try {
    await access(helper)
    return helper
  } catch {
    return null
  }
}
