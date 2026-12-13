import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { SSH_G_STDIO, type SshResolvedConfig } from '../config/ssh-g-config-resolution'
import {
  listDefaultIdentityFilePaths,
  resolveAgentSocket,
  resolveIdentityFilePaths
} from '../authentication/ssh-auth-resolution'
import { resolveSshConfigHomePath } from '../config/ssh-config-path-expansion'
import { readSshIdentityFile } from '../authentication/ssh-identity-file-read'
import {
  isOpenSshCertificatePublicKey,
  MAX_SSH_IDENTITY_FILE_BYTES
} from '../authentication/ssh-security-key-identity'
import { findSystemSshAsync } from './system-ssh-binary'

type CertificateConfig = Pick<
  SshResolvedConfig,
  'identityFile' | 'identityAgent' | 'certificateFile'
>

/** ssh2 drops certificate keys, including agent-held ones. Discover whether its verified public-key failure can use OpenSSH. */
export async function requiresSystemSshForCertificate(
  target: SshTarget,
  resolved: CertificateConfig | null
): Promise<boolean> {
  const sshPath = await findSystemSshAsync()
  if (!sshPath) {
    return false
  }
  const certificates = resolved?.certificateFile ?? []
  if (certificates.some((file) => file !== 'none')) {
    // OpenSSH owns loading configured files and reporting missing or invalid certificates.
    return true
  }
  if (certificates.length === 0) {
    const resolvedPaths = resolveIdentityFilePaths(target, resolved)
    const identities =
      resolvedPaths.length === 0 && !resolved && !target.identityFile && !target.identityFileNone
        ? listDefaultIdentityFilePaths()
        : resolvedPaths
    for (const identity of identities) {
      const certificate = await readSshIdentityFile(
        `${resolveSshConfigHomePath(identity)}-cert.pub`
      )
      if (certificate.contents && isOpenSshCertificatePublicKey(certificate.contents)) {
        return true
      }
    }
  }
  const agentSocket = resolveAgentSocket(target, resolved)
  if (!agentSocket) {
    return false
  }
  try {
    // Use OpenSSH's own agent reader: ssh2.getIdentities silently removes unsupported certificate types.
    const result = await runProcess({
      program: join(dirname(sshPath), process.platform === 'win32' ? 'ssh-add.exe' : 'ssh-add'),
      args: ['-L'],
      env: { ...process.env, SSH_AUTH_SOCK: agentSocket },
      stdio: SSH_G_STDIO,
      timeoutMs: 5_000,
      maxOutputBytes: MAX_SSH_IDENTITY_FILE_BYTES
    })
    return (
      result.code === 0 &&
      !result.timedOut &&
      result.stdout
        .split(/\r?\n/)
        .some((line) => isOpenSshCertificatePublicKey(Buffer.from(line, 'utf8')))
    )
  } catch {
    // An absent or unavailable agent keeps the existing key/password connection path available.
    return false
  }
}
