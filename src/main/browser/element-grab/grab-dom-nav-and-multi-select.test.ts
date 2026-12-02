// @vitest-environment happy-dom
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBrowserGuestPickerAuthority } from '../../../preload/browser/element-grab/browser-guest-picker-authority'
import { executeGrabScript, requestGrabExecution } from './grab-guest-execution'
import { GRAB_GUEST_ARM_SCRIPT } from './grab-guest-script'
import { attachGrabExecutionTransport } from './testing/grab-execution-transport-fixture'

afterEach(() => {
  document.body.replaceChildren()
  for (const host of document.querySelectorAll('#__orca-grab-host')) {
    host.remove()
  }
})

function trustedEvent<T extends Event>(event: T): T {
  Object.defineProperty(event, 'isTrusted', { configurable: true, value: true })
  return event
}

function readNestedRecord(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object' || !(key in value)) {
    return undefined
  }
  return Reflect.get(value, key)
}

function createRealOverlayGuest(): Electron.WebContents {
  const authority = createBrowserGuestPickerAuthority(() => true)
  const fixture = attachGrabExecutionTransport(
    Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      executeJavaScript: async (code: string) =>
        // Execute the real guest arm script in the happy-dom window context.
        new Function(code.trim().startsWith('(') ? `return ${code}` : code)()
    }),
    authority
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture implements the execution transport surface.
  return fixture as unknown as Electron.WebContents
}

describe('guest grab overlay DOM navigation and additive multi-select', () => {
  it('navigates up to parent, back down to remembered child, and guards text inputs', async () => {
    const card = document.createElement('section')
    card.id = 'pricing-card'
    const btn = document.createElement('button')
    btn.id = 'cta-btn'
    const icon = document.createElement('span')
    icon.id = 'cta-icon'
    icon.textContent = 'Go'
    btn.appendChild(icon)
    const input = document.createElement('input')
    input.id = 'search-box'
    card.append(btn, input)
    document.body.appendChild(card)

    document.elementFromPoint = () => icon
    // Stub top-layer popover APIs for happy-dom.
    HTMLElement.prototype.showPopover ??= () => {}
    HTMLElement.prototype.hidePopover ??= () => {}

    const guest = createRealOverlayGuest()
    await expect(
      executeGrabScript(guest, GRAB_GUEST_ARM_SCRIPT, { overlayControl: true })
    ).resolves.toBe(true)

    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 24, clientY: 24 }))

    // Walk up from span#cta-icon -> button#cta-btn through preload authority + overlay.
    const upToBtn = await requestGrabExecution(guest, '', {
      capturePick: 'hover',
      overlayAction: { action: 'navigateDom', argument: 'up' }
    })
    expect(upToBtn.ok).toBe(true)
    expect(
      readNestedRecord(readNestedRecord(upToBtn.ok ? upToBtn.value : null, 'target'), 'tagName')
    ).toBe('button')

    // Walk up again -> section#pricing-card.
    const upToCard = await requestGrabExecution(guest, '', {
      capturePick: 'hover',
      overlayAction: { action: 'navigateDom', argument: 'up' }
    })
    expect(upToCard.ok).toBe(true)
    expect(
      readNestedRecord(readNestedRecord(upToCard.ok ? upToCard.value : null, 'target'), 'tagName')
    ).toBe('section')

    // Walk down -> returns to button#cta-btn (remembered child).
    const downToBtn = await requestGrabExecution(guest, '', {
      capturePick: 'hover',
      overlayAction: { action: 'navigateDom', argument: 'down' }
    })
    expect(downToBtn.ok).toBe(true)
    expect(
      readNestedRecord(readNestedRecord(downToBtn.ok ? downToBtn.value : null, 'target'), 'tagName')
    ).toBe('button')

    // Typing inside a focused text input must not be hijacked by overlay ArrowUp.
    input.focus()
    const keyEvent = trustedEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true })
    )
    window.dispatchEvent(keyEvent)
    expect(keyEvent.defaultPrevented).toBe(false)

    await expect(executeGrabScript(guest, '', { clean: true })).resolves.toBe(true)
  })

  it('delivers additive picks on Shift+click while keeping the overlay armed', async () => {
    const first = document.createElement('button')
    first.id = 'first'
    first.textContent = 'First'
    const second = document.createElement('button')
    second.id = 'second'
    second.textContent = 'Second'
    document.body.append(first, second)

    let underPointer: Element = first
    document.elementFromPoint = () => underPointer
    HTMLElement.prototype.showPopover ??= () => {}
    HTMLElement.prototype.hidePopover ??= () => {}

    const guest = createRealOverlayGuest()
    await expect(
      executeGrabScript(guest, GRAB_GUEST_ARM_SCRIPT, { overlayControl: true })
    ).resolves.toBe(true)

    // First Shift+click (additive) leaves overlay host connected and interactive.
    const firstPickPromise = requestGrabExecution(guest, '', {
      selection: true,
      capturePick: 'held',
      overlayAction: { action: 'awaitClick' }
    })
    await vi.waitFor(() => {
      expect(
        document.querySelector('#__orca-grab-host')?.getAttribute('data-orca-grab-awaiting')
      ).toBe('1')
    })
    window.dispatchEvent(
      trustedEvent(new MouseEvent('click', { clientX: 10, clientY: 10, shiftKey: true, detail: 1 }))
    )
    const firstPick = await firstPickPromise
    expect(firstPick.ok).toBe(true)
    expect(readNestedRecord(firstPick.ok ? firstPick.value : null, '__orcaAdditive')).toBe(true)
    expect(document.querySelector('#__orca-grab-host')).not.toBeNull()

    // Second Shift+click on a different element immediately works without re-arming.
    underPointer = second
    const secondPickPromise = requestGrabExecution(guest, '', {
      selection: true,
      capturePick: 'held',
      overlayAction: { action: 'awaitClick' }
    })
    await vi.waitFor(() => {
      expect(
        document.querySelector('#__orca-grab-host')?.getAttribute('data-orca-grab-awaiting')
      ).toBe('2')
    })
    window.dispatchEvent(
      trustedEvent(new MouseEvent('click', { clientX: 80, clientY: 10, shiftKey: true, detail: 1 }))
    )
    const secondPick = await secondPickPromise
    expect(secondPick.ok).toBe(true)
    expect(
      readNestedRecord(
        readNestedRecord(
          readNestedRecord(secondPick.ok ? secondPick.value : null, 'payload'),
          'target'
        ),
        'textSnippet'
      )
    ).toBe('Second')

    await expect(executeGrabScript(guest, '', { clean: true })).resolves.toBe(true)
  })
})
