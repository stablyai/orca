// @vitest-environment happy-dom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { emitBotsChangedWindowEvent } from './bots-changed-window-event'
import { useBotLark } from './bot-lark-state'

const stateMock = vi.fn()

vi.mock('./bot-lark-calls', () => ({
  botLarkCalls: () => ({
    state: stateMock
  })
}))

function Probe(): React.JSX.Element {
  const view = useBotLark(LOCAL_EXECUTION_HOST_ID)
  if (view.status !== 'ready') {
    return <div>{view.status}</div>
  }
  const app = view.lark.apps[0]
  return (
    <div>
      {app?.ownerOpenId
        ? `paired:${app.ownerOpenId}:${app.groupMsgStatus ?? ''}`
        : `unpaired:${app?.pairingCode ?? ''}`}
    </div>
  )
}

describe('useBotLark live settings refresh', () => {
  beforeEach(() => {
    stateMock.mockReset()
  })

  afterEach(() => {
    cleanup()
  })

  it('refreshes state when host broadcasts a settings change after manual pairing', async () => {
    stateMock.mockResolvedValueOnce({
      ok: true,
      value: {
        apps: [
          {
            appId: 'cli_a1b2c3d4e5f60001',
            region: 'lark',
            botId: 'bot-scout',
            botName: 'Scout',
            groupMsgStatus: 'pending_admin',
            wsState: 'connected',
            pairingCode: '482913'
          }
        ]
      }
    })

    render(<Probe />)
    await waitFor(() => expect(screen.getByText('unpaired:482913')).toBeTruthy())

    stateMock.mockResolvedValueOnce({
      ok: true,
      value: {
        apps: [
          {
            appId: 'cli_a1b2c3d4e5f60001',
            region: 'lark',
            botId: 'bot-scout',
            botName: 'Scout',
            ownerOpenId: 'ou_owner_ada',
            ownerName: 'Ada',
            tenantName: 'Northstar Labs',
            groupMsgStatus: 'active',
            wsState: 'connected'
          }
        ]
      }
    })

    act(() => {
      emitBotsChangedWindowEvent(LOCAL_EXECUTION_HOST_ID, { kinds: ['settings'] })
    })

    await waitFor(() => expect(screen.getByText('paired:ou_owner_ada:active')).toBeTruthy())
  })
})
