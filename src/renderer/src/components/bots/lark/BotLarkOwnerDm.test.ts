import { base } from '../connectors/bot-connectors-host-fixture'
// @vitest-environment happy-dom
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { Bot, BotLarkApp } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  BotConnectorPageShown,
  BotConnectorRowKey,
  botConnectorRowKey,
  openBotConnectorPage,
  useBotConnectorPage
} from '@/lib/bots/settings/bot-connector-page'
import { BotConnectorPageRow } from '../connectors/BotConnectorPageRow'
import { BotLarkOwnerDm } from './BotLarkOwnerDm'

const previousApi = Object.getOwnPropertyDescriptor(window, 'api')

const TEST_APP: BotLarkApp = {
  appId: 'cli_repro_ui_0001',
  region: 'lark',
  botName: 'ReproScout',
  tenantName: 'Synthetic Org',
  ownerOpenId: 'ou_repro_owner_ui'
}

const TEST_BOT: Bot = {
  ...base,
  id: 'bot-repro-ui',
  name: 'ReproScout',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folderWorkspaceId: 'folder-repro-ui',
  agent: 'codex',
  larkApps: [TEST_APP],
  members: []
}

function Harness({ app = TEST_APP }: { app?: BotLarkApp }): React.JSX.Element {
  const entryKey = `lark:${app.appId}`
  const rowKey = botConnectorRowKey({ hostId: TEST_BOT.hostId, id: TEST_BOT.id }, entryKey)
  const page = useBotConnectorPage(
    { hostId: TEST_BOT.hostId, id: TEST_BOT.id },
    [{ key: entryKey }],
    []
  )
  const rowProps: React.ComponentProps<typeof BotConnectorPageRow> = {
    rowKey,
    page,
    name: 'Lark',
    description: 'Connected',
    status: null,
    icon: React.createElement('span', null, 'L'),
    children: React.createElement(BotLarkOwnerDm, { bot: TEST_BOT, app })
  }
  return React.createElement(
    BotConnectorPageShown.Provider,
    { value: page },
    React.createElement(
      BotConnectorRowKey.Provider,
      { value: rowKey },
      React.createElement(BotConnectorPageRow, rowProps)
    )
  )
}

describe('PR #86252 Item 4: BotLarkOwnerDm failed initial load hide/reopen behavior', () => {
  afterEach(() => {
    cleanup()
    openBotConnectorPage(null)
    vi.restoreAllMocks()
    if (previousApi) {
      Object.defineProperty(window, 'api', previousApi)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
  })

  it('retries a failed settings request without remounting and clears its stale error', async () => {
    let fail = true
    Reflect.set(window, 'api', {
      runtime: {
        call: async () => ({
          ok: true,
          result: fail
            ? { ok: false, error: 'unavailable' }
            : { ok: true, value: { selection: { mode: 'home' }, sessions: [] } }
        })
      }
    })
    const view = render(React.createElement(Harness))
    await waitFor(() => expect(view.getByRole('alert', { hidden: true })).toBeTruthy())
    fireEvent.click(view.getByRole('button', { name: 'Lark' }))
    fireEvent.click(view.getByRole('button', { name: /Connectors/i }))
    fireEvent.click(view.getByRole('button', { name: 'Lark' }))
    fail = false
    fireEvent.click(view.getByRole('button', { name: /Retry loading/i }))
    await waitFor(() => expect(view.getByRole('combobox').hasAttribute('disabled')).toBe(false))
    expect(view.queryByRole('alert')).toBeNull()
  })
})
