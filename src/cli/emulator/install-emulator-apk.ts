import { EMULATOR_INSTALL_RPC_TIMEOUT_MS } from '../../shared/emulator/simulator-app-timeouts'
import type { CommandHandler } from '../dispatch/dispatch'
import { getEmulatorCommandTarget } from './emulator-command-target'
import { RuntimeClientError } from '../runtime/connection/types'
import { installClientApk } from './install-client-apk'
import { resolveRepoPathArgument } from '../projects/repo-path-arguments'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
export const installEmulatorApk: CommandHandler = async ({ flags, client, cwd, json }) => {
  if (flags.get('upload') === true) {
    if (flags.get('on-client') || flags.get('reinstall')) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--upload uses the viewer APK installer and cannot be combined with --on-client or --reinstall.'
      )
    }
    const { uploadDeviceApk } = await import('./upload-device-apk.js')
    const res = await uploadDeviceApk(
      client,
      cwd,
      getRequiredStringFlag(flags, 'path'),
      getRequiredStringFlag(flags, 'device')
    )
    printResult(res, json, () => 'Installed uploaded APK')
    return
  }
  if (flags.get('on-client') === true) {
    const path = getRequiredStringFlag(flags, 'path')
    const res = await installClientApk(
      client,
      getRequiredStringFlag(flags, 'worktree'),
      path,
      getRequiredStringFlag(flags, 'device'),
      flags.get('reinstall') === true
    )
    printResult(res, json, () => `Installed ${path} on the client device`)
    return
  }
  const target = await getEmulatorCommandTarget(flags, cwd, client)
  const appPath = resolveRepoPathArgument(
    getRequiredStringFlag(flags, 'path'),
    cwd,
    client.isRemote,
    'Remote emulator install'
  )
  const res = await client.call(
    'emulator.install',
    {
      path: appPath,
      reinstall: flags.get('reinstall') === true,
      ...target
    },
    { timeoutMs: EMULATOR_INSTALL_RPC_TIMEOUT_MS }
  )
  printResult(res, json, () => `Installed ${appPath}`)
}
