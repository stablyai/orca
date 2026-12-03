import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { registerWslHookFsHandlers } from '../../../wsl-guest/commands/wsl-hook-fs-bridge'
import type { MethodHandler } from '../../../wsl-guest/transport/connection/dispatcher-contract'
import type { RelayDispatcher } from '../../../wsl-guest/transport/publication/dispatcher'
import { installRemoteManagedAgentHooks } from '../installation/remote-managed-hook-installers'
import { installWslGuestHooks } from './wsl-hook-fs-adapter'

it.skipIf(process.platform === 'win32')(
  'keeps the guest config unchanged when the agent is disabled during detection',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-wsl-hook-switch-'))
    try {
      const claudeDir = join(home, '.claude')
      const config = join(claudeDir, 'settings.json')
      const original = '{"permissions":{"allow":["Read"]}}'
      await mkdir(claudeDir)
      await writeFile(config, original)

      const handlers = new Map<string, MethodHandler>()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guest bridge only uses onRequest to register handlers.
      const guest = { onRequest: handlers.set.bind(handlers) } as unknown as RelayDispatcher
      registerWslHookFsHandlers(guest, home)
      const detection = Promise.withResolvers<{ agents: string[] }>()
      let disabledTuiAgents: string[] = []
      const install = installWslGuestHooks({
        mux: {
          async request(method, params = {}) {
            if (method === 'preflight.detectAgents') {
              return detection.promise
            }
            const handler = handlers.get(method)
            if (!handler) {
              throw new Error(`Unexpected guest method ${method}`)
            }
            return handler(params, { clientId: 1, isStale: () => false })
          }
        },
        guestHome: home,
        codexHomePath: null,
        distro: 'Test',
        installHooks: installRemoteManagedAgentHooks,
        settings: () => ({ agentStatusHooksEnabled: true, disabledTuiAgents }),
        warn: (message) => {
          throw new Error(message)
        },
        installCodex: async () => null
      })

      disabledTuiAgents = ['claude']
      detection.resolve({ agents: ['claude'] })
      await install

      expect(await readFile(config, 'utf8')).toBe(original)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }
)
