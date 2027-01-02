import { createHash } from 'node:crypto'
import path from 'node:path'
import { app } from 'electron'

export function browserClientFileStagingRoot(environmentId: string): string {
  const scope = createHash('sha256').update(environmentId).digest('hex').slice(0, 16)
  return path.join(app.getPath('temp'), 'orca-browser-file-channel', scope)
}
