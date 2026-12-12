import i18next from 'i18next'
import { expect, it } from 'vitest'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { Translate } from '../../i18n/mobile-i18n'
import { serverHostDownWord } from '../../bots/host-bot-listing'
import { serverHostHealthLabels } from './server-host-health'

it('translates desktop reach badges and preserves their English fallbacks', async () => {
  const i18n = i18next.createInstance()
  await i18n.init({
    lng: 'de',
    fallbackLng: 'en',
    resources: {
      de: {
        translation: {
          worktree: {
            serverHostHealth: {
              startOnComputer: 'Auf dem Computer starten',
              openOnComputer: 'Auf dem Computer öffnen'
            }
          }
        }
      }
    }
  })
  const t: Translate = (key, fallback) => i18n.t(key, { defaultValue: fallback })
  const host: MobileRelayHost = {
    hostId: 'runtime:stopped',
    label: 'Ubuntu',
    health: 'connecting',
    relay: 'unavailable'
  }
  const hosts: MobileRelayHost[] = [
    { ...host, stoppedOnDesktop: true },
    { ...host, hostId: 'runtime:unavailable', unavailableOnDesktop: true },
    { ...host, hostId: 'runtime:ready', health: 'available', relay: 'ready' }
  ]
  expect([...serverHostHealthLabels(hosts, t)]).toEqual([
    ['runtime:stopped', 'Auf dem Computer starten'],
    ['runtime:unavailable', 'Auf dem Computer öffnen']
  ])
  expect(serverHostDownWord(hosts[0]!, t)).toBe('Auf dem Computer starten')
  await i18n.changeLanguage('en')
  expect([...serverHostHealthLabels(hosts, t)]).toEqual([
    ['runtime:stopped', 'Start on computer'],
    ['runtime:unavailable', 'Open on computer']
  ])
})
