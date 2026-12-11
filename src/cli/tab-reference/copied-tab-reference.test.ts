import { describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  chatSessionForTabId,
  normalizeBrowserPageReference,
  resolveRecipientReference,
  resolveTerminalReference,
  type SessionTabsInventory
} from './copied-tab-reference'

const BROWSER_TAB = 'c6def874-6e3b-4f21-91da-9acf6759f976'
const TERMINAL_TAB = '0a7cc9d3-af43-4b69-bc20-c11d3f4c9d99'
const SPLIT_TAB = '5b1d2c3e-1111-4222-8333-944455556666'
const CHAT_SESSION = '0bf61e42-8693-47b2-aabd-40e22e81b930'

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

function clientFailing(code: string): RuntimeClient {
  const call = vi.fn(async () => {
    throw new RuntimeClientError(code, code)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolvers only use `call`.
  return { call } as unknown as RuntimeClient
}

describe('normalizeBrowserPageReference', () => {
  it('strips a pasted orcaTabId label, padding, and casing without any RPC call', () => {
    expect(normalizeBrowserPageReference(` orcaTabId: ${BROWSER_TAB.toUpperCase()} `)).toBe(
      BROWSER_TAB
    )
    expect(normalizeBrowserPageReference('popup:12')).toBe('popup:12')
  })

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
  it('maps a copied terminal tab id to the handle of its only terminal', async () => {
    const { client } = clientReturning(inventory)
    await expect(resolveTerminalReference(client, TERMINAL_TAB)).resolves.toBe('term_one')
    await expect(
      resolveTerminalReference(client, ` orcaTabId: ${TERMINAL_TAB.toUpperCase()} `)
    ).resolves.toBe('term_one')
  })

  it('passes a terminal handle through without a lookup', async () => {
    const { client, call } = clientReturning(inventory)
    await expect(resolveTerminalReference(client, 'term_one')).resolves.toBe('term_one')
    expect(call).not.toHaveBeenCalled()
  })

  it('refuses a split tab instead of picking one of its terminals', async () => {
    const { client } = clientReturning(inventory)
    await expect(resolveTerminalReference(client, SPLIT_TAB)).rejects.toMatchObject({
      code: 'invalid_argument',
      data: { nextSteps: ['--terminal term_a', '--terminal term_b'] }
    })
  })

  it('refuses a tab whose terminal has no handle yet', async () => {
    const { client } = clientReturning({
      snapshots: [
        {
          worktree: 'repo::/w',
          tabs: [{ type: 'terminal', id: 'x', parentTabId: TERMINAL_TAB, terminal: null }]
        }
      ]
    })
    await expect(resolveTerminalReference(client, TERMINAL_TAB)).rejects.toMatchObject({
      code: 'terminal_not_ready'
    })
  })

  it('prefers terminalTabId over orcaTabId when a unified tab id differs from parentTabId', async () => {
    const { client } = clientReturning(inventory)
    const block = `orcaTabId: 99999999-9999-4999-8999-999999999999\ntabKind: terminal\nterminalTabId: ${TERMINAL_TAB.toUpperCase()}`
    await expect(resolveTerminalReference(client, block)).resolves.toBe('term_one')
  })

  it('passes through on older hosts lacking session.tabs.listAll and surfaces other errors', async () => {
    await expect(
      resolveTerminalReference(clientFailing('method_not_found'), TERMINAL_TAB)
    ).resolves.toBe(TERMINAL_TAB)
    await expect(
      resolveTerminalReference(clientFailing('runtime_unavailable'), TERMINAL_TAB)
    ).rejects.toMatchObject({ code: 'runtime_unavailable' })
  })
})

describe('copied chat and recipient tab ids', () => {
  it('reads chat session ids from both copied and inventory forms', () => {
    expect(chatSessionForTabId(`structured-agent-session-${CHAT_SESSION}`)).toBe(CHAT_SESSION)
    expect(chatSessionForTabId(`orcaTabId: agent-session:${CHAT_SESSION}`)).toBe(CHAT_SESSION)
    expect(chatSessionForTabId(TERMINAL_TAB)).toBeNull()
  })

  it('maps chat ids without a lookup even with --on, and leaves remote terminal ids untouched', async () => {
    const { client, call } = clientReturning(inventory)
    await expect(
      resolveRecipientReference(client, `structured-agent-session-${CHAT_SESSION}`, {
        remote: true
      })
    ).resolves.toBe(`orca_session_id:${CHAT_SESSION}`)
    await expect(resolveRecipientReference(client, TERMINAL_TAB, { remote: true })).resolves.toBe(
      TERMINAL_TAB
    )
    expect(call).not.toHaveBeenCalled()
  })

  it('names --to in recovery steps for a split terminal tab recipient', async () => {
    const { client } = clientReturning(inventory)
    await expect(resolveRecipientReference(client, SPLIT_TAB)).rejects.toMatchObject({
      code: 'invalid_argument',
      data: { nextSteps: ['--to term_a', '--to term_b'] }
    })
  })
})
