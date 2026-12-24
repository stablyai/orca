import { createHash } from 'node:crypto'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'

// Saved with each SSH access link, so omit identityFiles: a config sync that fills it in would strand the link.
export function fingerprintRuntimeSshTarget(target: SshTarget): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        host: target.host,
        port: target.port,
        username: target.username,
        configHost: target.configHost,
        identityFile: target.identityFile,
        identityFileNone: target.identityFileNone,
        identityAgent: target.identityAgent,
        identitiesOnly: target.identitiesOnly,
        gssapiAuthentication: target.gssapiAuthentication,
        proxyCommand: target.proxyCommand,
        jumpHost: target.jumpHost,
        systemSshConnectionReuse: target.systemSshConnectionReuse,
        systemSshProxyConnectionReuse: target.systemSshProxyConnectionReuse
      })
    )
    .digest('hex')
}
