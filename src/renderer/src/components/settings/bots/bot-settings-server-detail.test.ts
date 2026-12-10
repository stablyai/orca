import { afterEach, describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { Translate } from '@/i18n/use-translate'
import type { BotSettingsComputer } from './bot-settings-computers'
import { botSettingsServerDetail } from './bot-settings-server-detail'

const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'win',
  hostEnvironmentId: 'wsl:Ubuntu'
})
// The key and the machine it names: which instruction is given, not its wording.
const t: Translate = (key, _fallback, values) =>
  typeof values?.machine === 'string' ? `${key}@${values.machine}` : key

function computer(state: BotSettingsComputer['state']): BotSettingsComputer {
  return {
    hostId: toRuntimeExecutionHostId(RELAYED),
    name: 'Ubuntu on Windows PC',
    local: false,
    state
  }
}

afterEach(() => setRelayedWslHosts([]))

describe('a WSL host’s group in Settings › Bots, reached through its machine', () => {
  const host = (stopped: boolean) =>
    setRelayedWslHosts([
      {
        environmentId: RELAYED,
        pairedEnvironmentId: 'win',
        pairedName: 'Windows PC',
        label: 'Ubuntu',
        distro: 'Ubuntu',
        relay: 'ready',
        ...(stopped ? { stopped: true as const } : {})
      }
    ])

  it('sends a stopped host to its machine to start, never offering to start it here', () => {
    host(true)
    expect(botSettingsServerDetail(computer('offline'), t)).toBe(
      'settings.bots.group.relayedWslStopped@Windows PC'
    )
  })

  it('sends an update to the machine the host runs on', () => {
    host(false)
    expect(botSettingsServerDetail(computer('update-needed'), t)).toBe(
      'settings.bots.group.relayedWslUpdateNeeded@Windows PC'
    )
    expect(botSettingsServerDetail(computer('offline'), t)).toBe('settings.bots.group.offline')
    expect(botSettingsServerDetail(computer('live'), t)).toBeNull()
  })
})
