import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { noteListedBots, useBotAvatarUpload } from './bot-avatar-uploads'

// Over half the undrawn budget each, so two undrawn pictures can't both stay.
const PNG = 'A'.repeat(5 * 1024 * 1024)
const PICTURE = `data:image/png;base64,${PNG}`

describe('bot avatar uploads', () => {
  it('keeps drawn pictures and reads an undrawn one again once it was dropped past the budget', async () => {
    const client = createFakeRpcClient()
    const shown = new Map<string, string | null>()
    function Avatar({ botId }: { botId: string }) {
      shown.set(botId, useBotAvatarUpload(botId, `upload:${botId}`, 'host-1'))
      return null
    }
    const settle = () => act(async () => {})
    const answerNext = async () => {
      await settle()
      client.requests.at(-1)?.resolve({ id: 'r', ok: true, result: { png: PNG } })
      await settle()
    }
    const reads = () =>
      ['a', 'b', 'c'].map(
        (botId) =>
          client.requests.filter(
            (request) => JSON.stringify(request.args[1]) === JSON.stringify({ botId })
          ).length
      )
    let renderer!: ReactTestRenderer
    // A new generation remounts every avatar in one commit.
    const draw = async (ids: string[], generation = 0) => {
      act(() =>
        renderer.update(
          createElement(
            'View',
            null,
            ids.map((id) => createElement(Avatar, { key: `${generation}:${id}`, botId: id }))
          )
        )
      )
      await settle()
    }
    noteListedBots(
      client,
      'host-1',
      ['a', 'b', 'c'].map((id) => ({ id, avatar: `upload:${id}` }))
    )
    act(() => {
      renderer = create(createElement('View'))
    })

    await draw(['a', 'b'])
    await answerNext()
    await answerNext()
    await draw(['b'])
    await draw(['b', 'c'])
    await answerNext()
    await draw(['b'])
    await draw(['a', 'b', 'c'])
    expect(shown.get('b')).toBe(PICTURE)
    expect(shown.get('c')).toBe(PICTURE)
    expect(reads()).toEqual([2, 1, 1])

    await answerNext()
    await draw(['a', 'b', 'c'], 1)
    expect([shown.get('a'), shown.get('b'), shown.get('c')]).toEqual([PICTURE, PICTURE, PICTURE])
    expect(reads()).toEqual([2, 1, 1])
    act(() => renderer.unmount())
  })

  it.each([
    ['listed after mount, A first', 'after', ['A', 'B']],
    ['listed after mount, B first', 'after', ['B', 'A']],
    ['listed before mount, A first', 'before', ['A', 'B']],
    ['listed before mount, B first', 'before', ['B', 'A']]
  ] as const)(
    'reads a shared bot id and version from each host only for its own key; no key draws none (%s)',
    async (_label, listing, order) => {
      const tag = `${listing}-${order.join('')}`
      const botId = `twin-${tag}`
      const hosts = {
        A: { key: `host-a-${tag}\nlocal`, client: createFakeRpcClient(), png: 'AAAA' },
        B: { key: `host-b-${tag}\nlocal`, client: createFakeRpcClient(), png: 'BBBB' }
      }
      const shown = new Map<string, string | null>()
      function Avatar({ name, hostKey }: { name: string; hostKey?: string }) {
        shown.set(name, useBotAvatarUpload(botId, 'upload:v1', hostKey))
        return null
      }
      const settle = () => act(async () => {})
      const list = (host: 'A' | 'B') =>
        noteListedBots(hosts[host].client, hosts[host].key, [{ id: botId, avatar: 'upload:v1' }])
      const answered = new Set<string>()
      const expectShown = () => {
        for (const host of ['A', 'B'] as const) {
          const picture = `data:image/png;base64,${hosts[host].png}`
          expect(shown.get(host)).toBe(answered.has(host) ? picture : null)
        }
        expect(shown.get('none')).toBeNull()
      }

      if (listing === 'before') {
        order.forEach(list)
      }
      let renderer!: ReactTestRenderer
      act(() => {
        renderer = create(
          createElement(
            'View',
            null,
            createElement(Avatar, { key: 'A', name: 'A', hostKey: hosts.A.key }),
            createElement(Avatar, { key: 'B', name: 'B', hostKey: hosts.B.key }),
            createElement(Avatar, { key: 'none', name: 'none' })
          )
        )
      })
      await settle()
      // Listed before mount, reads go one at a time in mount order; otherwise each waits for its own host.
      for (const host of listing === 'before' ? (['A', 'B'] as const) : order) {
        if (listing === 'after') {
          expect(hosts[host].client.requests).toHaveLength(0)
          list(host)
          await settle()
        }
        expect(hosts[host].client.requests.map((request) => request.args[1])).toEqual([{ botId }])
        hosts[host].client.requests[0]?.resolve({
          id: host,
          ok: true,
          result: { png: hosts[host].png }
        })
        answered.add(host)
        await settle()
        expectShown()
      }
      expect(hosts.A.client.requests).toHaveLength(1)
      expect(hosts.B.client.requests).toHaveLength(1)
      act(() => renderer.unmount())
    }
  )
})
