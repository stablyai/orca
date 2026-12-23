// Settings › Bots offers Wake for a relayed WSL host only when the wake can reach its machine, as
// the sidebar does. With the machine out of contact, an idle host's listing may be stale (a failed
// read's kept hosts, or a host never seen awake) and Wake would fail, so it reads unreachable.
import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import type { BotSettingsComputer } from './bot-settings-computers'
import { botSettingsServerDetail, relayedWslHostAwaitsWake } from './bot-settings-server-detail'

const awake: RelayedWslHostView = {
  environmentId: 'relayed-wsl:win:Ubuntu',
  pairedEnvironmentId: 'win',
  pairedName: 'Desk PC',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'unavailable'
}
const asleep: RelayedWslHostView = { ...awake, idle: true }
const computer: BotSettingsComputer = {
  hostId: toRuntimeExecutionHostId(awake.environmentId),
  name: 'Ubuntu on Desk PC',
  local: false,
  state: 'offline'
}

describe('an asleep relayed WSL host in Settings › Bots', () => {
  it('offers Wake while its machine is in contact', () => {
    expect(relayedWslHostAwaitsWake(computer, asleep, true)).toBe(true)
    expect(botSettingsServerDetail(computer, translate, asleep, true)).toContain(
      'asleep on Desk PC'
    )
  })

  it('reads unreachable, with no Wake, while its machine is out of contact', () => {
    expect(relayedWslHostAwaitsWake(computer, asleep, false)).toBe(false)
    const detail = botSettingsServerDetail(computer, translate, asleep, false)
    expect(detail).not.toContain('asleep')
    expect(detail).toContain('Ubuntu on Desk PC')
  })

  it('keeps the stopped line whether or not its machine is in contact', () => {
    const stopped: RelayedWslHostView = { ...awake, stopped: true }
    expect(relayedWslHostAwaitsWake(computer, stopped, true)).toBe(false)
    expect(botSettingsServerDetail(computer, translate, stopped, false)).toContain('stopped')
  })
})
