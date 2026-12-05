import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadSsh2 } from '../ssh/authentication/ssh2-module-load'

/** Signs with a throwaway SSH key, since real-Git tests cannot assume GnuPG. */
export function configureSshSigning(repoPath: string): void {
  const keyPath = join(repoPath, '.git', 'orca-test-signing-key')
  writeFileSync(keyPath, loadSsh2().utils.generateKeyPairSync('ed25519').private, { mode: 0o600 })
  const setConfig = (key: string, value: string): void => {
    execFileSync('git', ['config', key, value], { cwd: repoPath, stdio: 'ignore' })
  }
  setConfig('gpg.format', 'ssh')
  // Pin the default signer so a global gpg.ssh.program (e.g. op-ssh-sign) cannot take over.
  setConfig('gpg.ssh.program', 'ssh-keygen')
  setConfig('user.signingkey', keyPath)
}
