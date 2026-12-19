// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { RuntimePairingGeneratorForm } from './RuntimePairingGeneratorForm'
import type { RuntimePairingIntent } from './runtime-pairing-link-state'

afterEach(cleanup)

const LAN = { name: 'en0', address: '192.0.2.10' }
const ACCESS_LINK = 'orca://pair?code=first-link'
const BROWSER_LINK =
  'http://192.0.2.10:6768/web-index.html#pairing=orca%3A%2F%2Fpair%3Fcode%3Dfirst-link'

function form(intent: RuntimePairingIntent, address: string, accessLink = ACCESS_LINK) {
  return (
    <TooltipProvider>
      <RuntimePairingGeneratorForm
        intent={intent}
        loopbackAddress="127.0.0.1"
        networkInterfaces={[LAN]}
        disconnectedInterface={null}
        selectedAddress={address}
        refreshingNetworkInterfaces={false}
        isGeneratingPairing={false}
        webClientUrl={BROWSER_LINK}
        runtimePairingUrl={accessLink}
        copiedTarget={null}
        generatedAddress={address}
        grantRemoved={false}
        linkExpiry={null}
        onIntentChange={() => {}}
        onSelectedAddressChange={() => {}}
        onRefreshNetworkInterfaces={() => {}}
        onGenerate={() => {}}
        onCopy={() => {}}
      />
    </TooltipProvider>
  )
}

// The accessible name is the alt text, so finding by it also proves the alt carries no link.
async function showAccessLinkQr(): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole('button', { name: 'Show QR code for Access link' }))
  return await screen.findByRole('img', { name: 'QR code for Access link' })
}

it('hides the QR when the link is replaced', async () => {
  const view = render(form('another', LAN.address))
  await showAccessLinkQr()

  view.rerender(form('another', LAN.address, 'orca://pair?code=second-link'))

  expect(screen.queryByRole('img')).toBeNull()
  expect(
    screen
      .getByRole('button', { name: 'Show QR code for Access link' })
      .getAttribute('aria-expanded')
  ).toBe('false')
})

it('offers no QR for This computer and does not bring it back when switching away', async () => {
  // A custom loopback link stays current when the intent switches to This computer.
  const view = render(form('custom', '127.0.0.1'))
  await showAccessLinkQr()

  view.rerender(form('local', '127.0.0.1'))
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.queryByRole('button', { name: /QR code/ })).toBeNull()
  expect(screen.getByRole('button', { name: 'Copy Access link' })).toBeTruthy()

  view.rerender(form('custom', '127.0.0.1'))
  expect(screen.queryByRole('img')).toBeNull()
})
