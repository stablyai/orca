// LAB ONLY. Starts the terminal service from a real AppImage through the PR's own spawn code, as the fallback does.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawnDaemonChildProcess } from '../../src/main/daemon/launch/daemon-launched-child-spawn'
import { setAppEnvironment } from '../../src/shared/app-lifecycle/app-environment'

const [appImagePath = '', data = '', appVersion = ''] = process.argv.slice(2)
mkdirSync(join(data, 'daemon'), { recursive: true, mode: 0o700 })
setAppEnvironment({
  getPath: () => data,
  getAppPath: () => data,
  getVersion: () => appVersion,
  isPackaged: () => true,
  onWillQuit: () => {},
  exit: (code) => process.exit(code),
  getAppMetrics: () => []
})
const entry = 'resources/app.asar.unpacked/out/main/daemon-entry.js'
const child = spawnDaemonChildProcess(
  {
    entryPath: entry,
    forkEntryPath: entry,
    appImage: {
      appImagePath,
      entryPathInAppDir: entry,
      appPathInAppDir: 'resources/app.asar',
      appVersion
    },
    userDataPath: data,
    socketPath: join(data, 'daemon', 'd.sock'),
    tokenPath: join(data, 'daemon', 'd.token'),
    pidPath: join(data, 'daemon', 'd.pid'),
    launchNonce: 'flag-check',
    macosLoginSessionWatch: false
  },
  false
)
child.stderr?.on('data', (d) => process.stderr.write(d))
child.on('message', (message) => {
  process.stdout.write(`READY ${JSON.stringify(message)}\n`)
})
child.on('exit', (code, signal) => {
  process.stdout.write(`EXIT ${code} ${signal}\n`)
  process.exit(1)
})
