import { describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import {
  chatSessionForTabId,
  normalizeBrowserPageReference,
  resolveTerminalReference,
  type SessionTabsInventory
} from './copied-tab-reference'

const BROWSER_TAB = 'c6def874-6e3b-4f21-91da-9acf6759f976'
const TERMINAL_TAB = '0a7cc9d3-af43-4b69-bc20-c11d3f4c9d99'
const SPLIT_TAB = '5b1d2c3e-1111-4222-8333-944455556666'

const inventory: SessionTabsInventory = {
  snapshots: [
    {
      worktree: 'repo::/w',
      tabs: [
        {
          type: 'terminal',
          id: `${TERMINAL_TAB}::l`,
          parentTabId: TERMINAL_TAB,
          terminal: 'term_one'
        },
        { type: 'terminal', id: `${SPLIT_TAB}::a`, parentTabId: SPLIT_TAB, terminal: 'term_a' },
        { type: 'terminal', id: `${SPLIT_TAB}::b`, parentTabId: SPLIT_TAB, terminal: 'term_b' }
      ]
    }
  ]
}

function clientReturning(result: unknown): {
  client: RuntimeClient
  call: ReturnType<typeof vi.fn>
} {
  const call = vi.fn(async () => ({ id: 'req', ok: true, result }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolvers only use `call`.
  return { client: { call } as unknown as RuntimeClient, call }
}

describe('normalizeBrowserPageReference', () => {
  it('reads the identifier each command needs out of a whole pasted Copy Tab ID block', async () => {
    expect(
      normalizeBrowserPageReference(
        `orcaTabId: ${BROWSER_TAB}\ntabKind: browser\nbrowserPageId: page-9\n`
      )
    ).toBe('page-9')
    expect(normalizeBrowserPageReference(`orcaTabId: ${BROWSER_TAB}\r\ntabKind: browser`)).toBe(
      BROWSER_TAB
    )
    const { client } = clientReturning(inventory)
    await expect(
      resolveTerminalReference(client, `orcaTabId: ${TERMINAL_TAB}\ntabKind: terminal`)
    ).resolves.toBe('term_one')
    expect(
      chatSessionForTabId(`orcaTabId: agent-chat-tab-v1-1\ntabKind: chat\norcaSessionId: sess-42`)
    ).toBe('sess-42')
  })
})

describe('resolveTerminalReference', () => {
  it('refuses a split tab instead of picking one of its terminals', async () => {
    const { client } = clientReturning(inventory)
    await expect(resolveTerminalReference(client, SPLIT_TAB)).rejects.toMatchObject({
      code: 'invalid_argument',
      data: { nextSteps: ['--terminal term_a', '--terminal term_b'] }
    })
  })
})
