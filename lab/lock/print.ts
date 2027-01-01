import { writeFileSync } from 'node:fs'
import { posixStealInstallLockCommand, tryCreateInstallLockCommand, windowsStealInstallLockScript } from '../../src/main/managed-server/install/remote-install-lock-commands'
import { getRemoteHostPlatform } from '../../src/main/ssh/remote-host/ssh-remote-platform'
const [os, lock, out] = process.argv.slice(2) as [string, string, string]
const host = getRemoteHostPlatform(os as never)
const owner = { fileName: '.orca-fence-owner', token: '3f0c9a1e-1111-4222-8333-444455556666' }
writeFileSync(`${out}/create`, tryCreateInstallLockCommand(host, lock, owner))
writeFileSync(`${out}/steal`, os.startsWith('win') ? windowsStealInstallLockScript(lock, 1200, owner) : posixStealInstallLockCommand(host, lock, 1200, owner))
writeFileSync(`${out}/create-bad`, tryCreateInstallLockCommand(host, lock, { ...owner, fileName: os.startsWith('win') ? 'none\\owner' : 'none/owner' }))
