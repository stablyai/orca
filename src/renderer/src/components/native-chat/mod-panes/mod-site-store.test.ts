import { describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionModPaneOperation,
  AgentSessionModPaneResult
} from '../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import { ModSiteStore } from './mod-site-store'

function harness() {
  const asked: { id: string; answer: (result: AgentSessionModPaneResult) => Promise<void> }[] = []
  const store = new ModSiteStore((operation: AgentSessionModPaneOperation) => {
    if (operation.action !== 'render-site') {
      throw new Error('unexpected operation')
    }
    return new Promise((resolve) => {
      asked.push({
        id: operation.instanceId,
        answer: async (result) => {
          resolve(result)
          await new Promise((settled) => setTimeout(settled, 0))
        }
      })
    })
  })
  const row = (instanceId: string): void => {
    store.subscribe({ component: 'UserMessage', instanceId }, () => {})
    store.request({
      component: 'UserMessage',
      instanceId,
      props: { text: instanceId },
      columns: 80,
      rows: 24
    })
  }
  return { store, asked, row }
}

const drawn = (tree: string): AgentSessionModPaneResult => ({ status: 'ok', hooked: true, tree })
const undrawn: AgentSessionModPaneResult = { status: 'ok', hooked: false }

describe('ModSiteStore', () => {
  it('asks once for a component no mod draws, and again only after the mods change', async () => {
    const { store, asked, row } = harness()
    store.setLive(true)
    row('a')
    row('b')
    row('c')
    expect(asked.map(({ id }) => id)).toEqual(['a'])
    await asked[0].answer(undrawn)
    row('d')
    expect(asked).toHaveLength(1)

    store.invalidate(null)
    expect(asked).toHaveLength(2)
    await asked[1].answer(drawn('first'))
    expect(
      asked
        .slice(2)
        .map(({ id }) => id)
        .toSorted()
    ).toEqual(['b', 'c', 'd'])
  })

  it('does not let an answer from before the mods changed stop later asks', async () => {
    const { store, asked, row } = harness()
    store.setLive(true)
    row('a')
    store.invalidate(null)
    await asked[0].answer(undrawn)
    expect(asked).toHaveLength(2)
    await asked[1].answer(drawn('new'))
    expect(store.answerOf({ component: 'UserMessage', instanceId: 'a' })?.tree).toBe('new')
  })

  it('folds redraw requests that arrive during an ask into one more ask', async () => {
    const { store, asked, row } = harness()
    store.setLive(true)
    row('a')
    const site = { component: 'UserMessage', instanceId: 'a' } as const
    store.invalidate([site])
    store.invalidate([site])
    expect(asked).toHaveLength(1)
    await asked[0].answer(drawn('old'))
    expect(asked).toHaveLength(2)
    await asked[1].answer(drawn('new'))
    expect(asked).toHaveLength(2)
    expect(store.answerOf(site)?.tree).toBe('new')
  })

  it('drops every drawing when the process ends, late answers included', async () => {
    const { store, asked, row } = harness()
    store.setLive(true)
    row('a')
    await asked[0].answer(drawn('kept'))
    store.invalidate(null)
    store.setLive(false)
    expect(store.answerOf({ component: 'UserMessage', instanceId: 'a' })).toBeNull()
    await asked[1].answer(drawn('late'))
    expect(store.answerOf({ component: 'UserMessage', instanceId: 'a' })).toBeNull()
  })
  it('does not let an answer from an ended process speak for the next one', async () => {
    const { store, asked, row } = harness()
    store.setLive(true)
    row('a')
    store.setLive(false)
    store.setLive(true)
    await asked[0].answer(drawn('old'))
    expect(store.answerOf({ component: 'UserMessage', instanceId: 'a' })).toBeNull()
    expect(asked).toHaveLength(2)
    await asked[1].answer(drawn('new'))
    expect(store.answerOf({ component: 'UserMessage', instanceId: 'a' })?.tree).toBe('new')
  })

  it('tries a failed first ask again later, once, and then draws the rows that waited', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0)
    const { store, asked, row } = harness()
    store.setLive(true)
    row('a')
    row('b')
    await asked[0].answer({ status: 'failed', message: null })
    row('c')
    expect(asked).toHaveLength(1)
    now.mockReturnValue(60_000)
    row('d')
    row('e')
    expect(asked).toHaveLength(2)
    await asked[1].answer(drawn('d'))
    expect(
      asked
        .slice(2)
        .map(({ id }) => id)
        .toSorted()
    ).toEqual(['a', 'b', 'c', 'e'])
    now.mockRestore()
  })
  it('draws again a site the mod asked for while the first ask was out', async () => {
    const { store, asked, row } = harness()
    store.setLive(true)
    row('a')
    row('b')
    store.invalidate([{ component: 'UserMessage', instanceId: 'b' }])
    await asked[0].answer(undrawn)
    expect(asked).toHaveLength(2)
    await asked[1].answer(drawn('new'))
    expect(asked.slice(1).map(({ id }) => id)).toContain('b')
  })
})
