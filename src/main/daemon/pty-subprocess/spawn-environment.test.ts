import { expect, it } from 'vitest'
import { createPtyShellLaunchPlan } from './shell-launch-plan'
import { createDaemonPtyEnvironment } from './spawn-environment'

it.skipIf(process.platform !== 'win32')(
  'passes the selected chat script and its guest directory through a WSL launch',
  () => {
    const opts = {
      sessionId: 'pane',
      cols: 80,
      rows: 24,
      cwd: String.raw`\\wsl.localhost\Ubuntu\home\demo`,
      env: { ORCA_CHAT_CODE: 'pwd', ORCA_CHAT_CWD: '/home/demo', WSLENV: 'EXAMPLE/u' }
    }
    const env = createDaemonPtyEnvironment(opts)
    createPtyShellLaunchPlan(opts, env)
    expect(env.WSLENV.split(':')).toEqual(
      expect.arrayContaining(['EXAMPLE/u', 'ORCA_CHAT_CODE/u', 'ORCA_CHAT_CWD/u'])
    )
  }
)
