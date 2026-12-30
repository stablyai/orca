// LAB ONLY. Prints the command this build's desktop sends over SSH to start the server in a slot.
import { orcadLaunchCommand } from '../../src/main/managed-server/install/orcad-remote-launch'
import { windowsOrcadLaunchCommand } from '../../src/main/managed-server/install/orcad-remote-launch-windows'
import { getRemoteHostPlatform } from '../../src/main/ssh/remote-host/ssh-remote-platform'

const [detach, slot = '', node = '', entry = '', version = '', data = ''] = process.argv.slice(2)
const target = `${process.platform}-${process.arch}`
if (target !== 'linux-x64' && target !== 'darwin-arm64' && target !== 'win32-x64') {
  throw new Error(`no SSH command for ${target}`)
}
const host = getRemoteHostPlatform(target)
const spec = {
  remoteInstallDir: slot,
  nodePath: node,
  fullVersion: version,
  userDataDir: data,
  bindHost: '127.0.0.1',
  port: 0,
  activationRoot: `${data}-act`
}
process.stdout.write(
  host.os === 'win32'
    ? windowsOrcadLaunchCommand(host, spec, node, entry)
    : orcadLaunchCommand(host, spec, detach === 'setsid' ? 'setsid' : 'nohup')
)
