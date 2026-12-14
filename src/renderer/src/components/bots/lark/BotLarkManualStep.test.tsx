// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ConnectorLarkAppStatus } from '../../../../../shared/connector-bot-lark-contract'
import { LarkManualFinishStep } from './BotLarkManualFinishStep'
import { LarkManualStep } from './BotLarkManualStep'

const COMMON = {
  botName: 'Scout',
  hostLabel: "Maya's MacBook",
  service: 'Feishu',
  onClose: () => {}
}

const APP: ConnectorLarkAppStatus = {
  appId: 'cli_a1b2c3d4e5f60001',
  region: 'feishu',
  botId: 'bot-scout',
  botName: 'LarkScout',
  tenantName: 'Northstar Labs',
  groupMode: 'mention_only',
  groupMsgStatus: 'not_requested',
  activationPending: true,
  wsState: 'connected'
}

function renderManual(busy: boolean, onPickRegion = vi.fn()): ReturnType<typeof render> {
  return render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <LarkManualStep
          {...COMMON}
          busy={busy}
          step={{ kind: 'manual', region: 'feishu', groupMode: 'mention_only', error: null }}
          onPickRegion={onPickRegion}
          onConnect={vi.fn()}
          onUseQr={vi.fn()}
        />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
}

afterEach(cleanup)

describe('LarkManualStep', () => {
  it('locks the region picker while a connect request is in flight and frees it after', () => {
    const onPickRegion = vi.fn()
    const { rerender } = renderManual(true, onPickRegion)
    const lockedLark = screen.getByRole('radio', { name: 'Lark' })
    expect(lockedLark.hasAttribute('disabled')).toBe(true)
    fireEvent.click(lockedLark)
    expect(onPickRegion).not.toHaveBeenCalled()

    rerender(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <LarkManualStep
            {...COMMON}
            busy={false}
            step={{ kind: 'manual', region: 'feishu', groupMode: 'mention_only', error: null }}
            onPickRegion={onPickRegion}
            onConnect={vi.fn()}
            onUseQr={vi.fn()}
          />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )
    const freeLark = screen.getByRole('radio', { name: 'Lark' })
    expect(freeLark.hasAttribute('disabled')).toBe(false)
    fireEvent.click(freeLark)
    expect(onPickRegion).toHaveBeenCalledWith('lark')
  })
})

describe('LarkManualFinishStep', () => {
  it('shows the unpublished-version guidance and prints a markup-looking bot name literally', () => {
    render(
      <TooltipProvider>
        <ConfirmationDialogProvider>
          <LarkManualFinishStep
            {...COMMON}
            botName="<strong>Scout</strong>"
            busy={false}
            step={{
              kind: 'manual-finish',
              region: 'feishu',
              groupMode: 'mention_only',
              app: APP,
              connectedAt: 0,
              pairingCode: '482913',
              error: null
            }}
          />
        </ConfirmationDialogProvider>
      </TooltipProvider>
    )

    expect(screen.getByText('Waiting for the app version to be published')).toBeTruthy()
    const body = screen.getByText((_, element) => {
      return (
        element?.tagName === 'P' &&
        Boolean(element.textContent?.includes('has not released')) &&
        Boolean(element.textContent?.includes('does not push messages to it'))
      )
    })
    // The escaped name reaches the sentence as text; it must not become a <strong> element.
    expect(body.textContent).toContain('<strong>Scout</strong>')
    expect(body.querySelector('strong')).toBeNull()
  })
})
