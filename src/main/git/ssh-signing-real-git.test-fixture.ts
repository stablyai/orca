import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

/** Signs with a throwaway SSH key, since real-Git tests cannot assume GnuPG. */
export function configureSshSigning(repoPath: string): void {
  const keyPath = join(repoPath, '.git', 'orca-test-signing-key')
  // Why: ssh-keygen must make the key it later signs with. ssh2's ed25519 keys drop a
  // leading zero byte of the public key (1 in 256), which ssh-keygen then refuses to load.
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', keyPath], {
    stdio: 'ignore'
  })
  const setConfig = (key: string, value: string): void => {
    execFileSync('git', ['config', key, value], { cwd: repoPath, stdio: 'ignore' })
  }
  setConfig('gpg.format', 'ssh')
  // Pin the default signer so a global gpg.ssh.program (e.g. op-ssh-sign) cannot take over.
  setConfig('gpg.ssh.program', 'ssh-keygen')
  setConfig('user.signingkey', keyPath)
}
