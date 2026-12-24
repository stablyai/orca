import { createHash } from 'node:crypto'
import { serializeSshTargetConnectionSettings } from '../../../shared/remote-runtime/ssh/ssh-target-connection-settings'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'

export function fingerprintRuntimeSshTarget(target: SshTarget): string {
  return createHash('sha256').update(serializeSshTargetConnectionSettings(target)).digest('hex')
}
