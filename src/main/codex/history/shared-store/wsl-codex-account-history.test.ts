import { expect, it } from 'vitest'
import { WslCodexAccountHistoryLaunches } from './wsl-codex-account-history'

it.each(['incomplete', 'truncated', 'failed'])(
  'requires a confirmed WSL detach before a private launch after a %s result',
  async (failure) => {
    let retry = false
    const launches = new WslCodexAccountHistoryLaunches({
      async runHelper() {
        if (retry) {
          return '{"result":"unshared","pendingDir":"/pending"}'
        }
        if (failure === 'failed') {
          throw new Error('guest stopped')
        }
        return failure === 'truncated' ? '{' : '{"result":"incomplete","pendingDir":"/pending"}'
      },
      requireRunning: async () => {},
      subscribeStops: () => () => {}
    })
    const target = { distro: 'Ubuntu', accountHome: '/account', storeHome: '/store', shared: false }
    await expect(launches.run(target, { forLaunch: true })).rejects.toThrow('private history')
    retry = true
    await expect(launches.run(target, { forLaunch: true })).resolves.toBeUndefined()
  }
)
