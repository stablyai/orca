// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { structuredAgentSessionStatusBlock } from '../../../../../../shared/agent-session/view/structured-agent-session-status-block'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'
import {
  NativeChatOrcaStopContext,
  type NativeChatOrcaStopView
} from './native-chat-orca-stop-context'

afterEach(cleanup)

const ROW = 'error-row'
const block = structuredAgentSessionStatusBlock(
  {
    kind: 'status',
    tone: 'error',
    text: "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"
  },
  { kind: 'turn', turnItemId: 'turn-1' },
  ROW
)

function view(overrides: Partial<NativeChatOrcaStopView>): NativeChatOrcaStopView {
  return {
    hostLabel: null,
    remoteHost: false,
    continueAvailable: false,
    offeredTurnItemId: null,
    continueNow: () => {},
    usageLimitTurnItemId: null,
    continueUsageLimit: () => {},
    ...overrides
  }
}

function renderRow(stopView: NativeChatOrcaStopView, messageId = ROW): void {
  render(
    <TooltipProvider>
      <NativeChatOrcaStopContext.Provider value={stopView}>
        <NativeChatNoticeRow block={block} messageId={messageId} />
      </NativeChatOrcaStopContext.Provider>
    </TooltipProvider>
  )
}

describe('lost-connection error row', () => {
  it('offers Continue on the latest turn’s error row', () => {
    const continueNetworkFailure = vi.fn()
    renderRow(view({ networkFailureRowId: ROW, continueNetworkFailure }))
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }))
    expect(continueNetworkFailure).toHaveBeenCalledTimes(1)
  })

  it('offers nothing on an older error row', () => {
    renderRow(view({ networkFailureRowId: ROW, continueNetworkFailure: vi.fn() }), 'older-row')
    expect(screen.queryByRole('button', { name: /Continue/ })).toBeNull()
  })

  it('says it continues by itself, and can be told not to', () => {
    const cancelNetworkAutoContinue = vi.fn()
    renderRow(
      view({
        networkFailureRowId: ROW,
        continueNetworkFailure: vi.fn(),
        networkAutoWaiting: true,
        cancelNetworkAutoContinue
      })
    )
    expect(screen.getByText(/continues by itself when the internet is back/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: "Don't continue" }))
    expect(cancelNetworkAutoContinue).toHaveBeenCalledTimes(1)
  })
})
