import { runProcess } from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import * as wsl from '../execution/wsl-exe-process'
import { getWslHomeAsync } from './wsl-home-probe'

it.skipIf(process.platform === 'win32')('resolves a WSL home without bash installed', async () => {
  vi.spyOn(wsl, 'runWslExe').mockImplementationOnce(async (args) => {
    // Run the guest command with /bin/sh available but no bash on PATH.
    const [program, ...argv] = args.slice(args.indexOf('--exec') + 1)
    return wsl.wslExeStdout(
      await runProcess({
        program,
        args: argv,
        env: { PATH: '/nonexistent', HOME: '/home/alice' },
        timeoutMs: 5000
      })
    )
  })

  expect(await getWslHomeAsync('Alpine')).toBe('\\\\wsl.localhost\\Alpine\\home\\alice')
})
