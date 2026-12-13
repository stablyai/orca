import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readHostKeyType } from './ssh-known-hosts'
import { hostKeyFingerprintOf } from './ssh-host-key-verifier'

export type SystemSshVerifiedHostKeyOptions = {
  file: string
  hostKeyAlias: string
  fingerprint: string
  ignoreUnknown?: string
}

/** One accepted ssh2 handshake's key, retained for every OpenSSH command in that session. */
export type SystemSshVerifiedHostKey = {
  options: SystemSshVerifiedHostKeyOptions
  dispose: () => Promise<void>
}

export async function createSystemSshVerifiedHostKey(input: {
  host: string
  port: number
  hostKeyAlias?: string
  key: Buffer
  ignoreUnknown?: string
}): Promise<SystemSshVerifiedHostKey> {
  const keyType = readHostKeyType(input.key)
  if (!keyType) {
    throw new Error('The accepted SSH host key could not be read.')
  }
  const hostKeyAlias =
    input.hostKeyAlias ?? (input.port === 22 ? input.host : `[${input.host}]:${input.port}`)
  const directory = await mkdtemp(join(tmpdir(), 'orca-ssh-verified-host-'))
  const dispose = () => rm(directory, { recursive: true, force: true })
  const file = join(directory, 'known_hosts')
  try {
    await writeFile(file, `${hostKeyAlias} ${keyType} ${input.key.toString('base64')}\n`, {
      flag: 'wx',
      mode: 0o600
    })
  } catch (error) {
    await dispose()
    throw error
  }
  return {
    options: {
      file,
      hostKeyAlias,
      fingerprint: hostKeyFingerprintOf(input.key),
      ignoreUnknown: input.ignoreUnknown
    },
    dispose
  }
}

/** The existing verifier already decided trust; OpenSSH must see exactly that accepted key. */
export function verifiedHostKeySshArgs(pin: SystemSshVerifiedHostKeyOptions): string[] {
  const path = (process.platform === 'win32' ? pin.file.replaceAll('\\', '/') : pin.file)
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('%', '%%')
  return [
    '-o',
    `IgnoreUnknown=${[pin.ignoreUnknown, 'KnownHostsCommand'].filter(Boolean).join(',')}`,
    '-o',
    'KnownHostsCommand=none',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    `UserKnownHostsFile="${path}"`,
    '-o',
    'GlobalKnownHostsFile=none',
    '-o',
    'VerifyHostKeyDNS=no',
    '-o',
    'NoHostAuthenticationForLocalhost=no',
    '-o',
    'UpdateHostKeys=no',
    '-o',
    'CheckHostIP=no',
    '-o',
    `HostKeyAlias=${pin.hostKeyAlias}`
  ]
}
