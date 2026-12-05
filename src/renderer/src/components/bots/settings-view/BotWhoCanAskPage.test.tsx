// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import { ORCHESTRATION_PAIRED_SERVER_ASK_SERVERS_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { BotWhoCanAskPage } from './BotWhoCanAskPage'
import type * as PairedServersWhoCanAsk from './BotPairedServersWhoCanAsk'

const feature = vi.hoisted(() => ({ on: false }))
vi.mock('../paired-server-asks-on', () => ({ pairedServerAsksOn: () => feature.on }))
vi.mock('../bot-connector-entries', () => ({ useBotConnectorEntries: () => [] }))
vi.mock('../../settings/bots/BotConnectorsSection', () => ({
  BotNoConnectors: () => <p>No connectors</p>
}))
vi.mock('./BotPairedServersWhoCanAsk', async (importOriginal) => ({
  ...(await importOriginal<typeof PairedServersWhoCanAsk>()),
  // Holds the bot it mounted with, as the real section holds that bot's servers.
  BotPairedServersWhoCanAsk: ({ bot }: { bot: Bot }) => {
    const [mountedFor] = useState(bot.id)
    return (
      <>
        <h3>Paired servers</h3>
        <p>Mounted for {mountedFor}</p>
      </>
    )
  }
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the page reads only the bot's host.
const bot = { id: 'docs', name: 'Docs', hostId: 'local' } as Bot

afterEach(() => {
  cleanup()
  feature.on = false
})

describe('Who can ask, paired servers', () => {
  it('shows no Paired servers section while this computer takes no asks from paired servers', () => {
    render(<BotWhoCanAskPage bot={bot} />)
    expect(screen.queryByText('Paired servers')).toBeNull()
  })

  it('shows the section with no connector once this computer takes their asks', () => {
    feature.on = true
    render(<BotWhoCanAskPage bot={bot} />)
    expect(screen.getByText('Paired servers')).toBeTruthy()
    expect(screen.getByText('No connectors')).toBeTruthy()
  })

  it('starts the section over for another bot', () => {
    feature.on = true
    const { rerender } = render(<BotWhoCanAskPage bot={bot} />)
    rerender(<BotWhoCanAskPage bot={{ ...bot, id: 'ops' }} />)
    expect(screen.getByText('Mounted for ops')).toBeTruthy()
  })

  it("shows the section once a paired host's status arrives", () => {
    render(<BotWhoCanAskPage bot={{ ...bot, hostId: 'runtime:server' }} />)
    expect(screen.queryByText('Paired servers')).toBeNull()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only capabilities are read.
    const entry = {
      checkedAt: 1,
      status: { capabilities: [ORCHESTRATION_PAIRED_SERVER_ASK_SERVERS_RUNTIME_CAPABILITY] }
    } as unknown as RuntimeEnvironmentStatus
    act(() => useAppStore.setState({ runtimeStatusByEnvironmentId: new Map([['server', entry]]) }))
    expect(screen.getByText('Paired servers')).toBeTruthy()
  })
})
