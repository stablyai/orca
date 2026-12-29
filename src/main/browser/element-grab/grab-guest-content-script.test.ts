// @vitest-environment happy-dom
import { runInThisContext } from 'node:vm'
import { afterEach, expect, it } from 'vitest'
import type { BrowserGrabPayload } from '#shared/browser/element-grab/browser-grab-types'
import { clampGrabPayload } from './browser-grab-payload'
import { GRAB_GUEST_ARM_SCRIPT } from './grab-guest-script'

const originalElementFromPoint = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
const originalShowPopover = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover')
const originalHidePopover = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'hidePopover')

function restoreDescriptor(
  target: object,
  key: string,
  descriptor: PropertyDescriptor | undefined
): void {
  if (descriptor) {
    Object.defineProperty(target, key, descriptor)
  } else {
    Reflect.deleteProperty(target, key)
  }
}

afterEach(() => {
  document.body.replaceChildren()
  for (const host of document.querySelectorAll('#__orca-grab-host')) {
    host.remove()
  }
  restoreDescriptor(document, 'elementFromPoint', originalElementFromPoint)
  restoreDescriptor(HTMLElement.prototype, 'showPopover', originalShowPopover)
  restoreDescriptor(HTMLElement.prototype, 'hidePopover', originalHidePopover)
})

function grabHoveredPayload(
  documentHit: Element,
  shadowHit?: { shadow: ShadowRoot; target: Element }
): BrowserGrabPayload {
  // Happy DOM lacks the Popover API that the guest overlay calls while arming.
  if (!('showPopover' in HTMLElement.prototype)) {
    Object.defineProperty(HTMLElement.prototype, 'showPopover', {
      configurable: true,
      writable: true,
      value: () => {}
    })
  }
  if (!('hidePopover' in HTMLElement.prototype)) {
    Object.defineProperty(HTMLElement.prototype, 'hidePopover', {
      configurable: true,
      writable: true,
      value: () => {}
    })
  }
  document.elementFromPoint = () => documentHit
  if (shadowHit) {
    Object.defineProperty(shadowHit.shadow, 'elementFromPoint', {
      configurable: true,
      value: () => shadowHit.target
    })
  }

  const control: unknown = runInThisContext(GRAB_GUEST_ARM_SCRIPT)
  if (typeof control !== 'function') {
    throw new Error('Grab guest script did not return a control callback')
  }
  try {
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: 10, clientY: 10 }))
    const pick: unknown = control('extractHover')
    if (typeof pick !== 'function') {
      throw new Error('Grab guest script did not return a hover pick control')
    }
    const result: unknown = pick('payload')
    const rawPayload =
      result && typeof result === 'object' && 'payload' in result ? result.payload : null
    const clamped = clampGrabPayload(rawPayload)
    if (!clamped) {
      throw new Error('Grab guest script returned an invalid grab payload')
    }
    return clamped
  } finally {
    control('teardown')
  }
}

it('falls back to title on an icon button when aria-label is blank and keeps raw ariaLabel', () => {
  const button = document.createElement('button')
  button.setAttribute('aria-label', '   ')
  button.setAttribute('title', 'Copy')
  button.append(document.createElementNS('http://www.w3.org/2000/svg', 'svg'))
  document.body.append(button)

  const payload = grabHoveredPayload(button)

  expect(payload.target.accessibility.accessibleName).toBe('Copy')
  expect(payload.target.accessibility.ariaLabel).toBe('   ')
})

it('resolves shadow-root aria-labelledby within the shadow tree and never falls back to the outer document', () => {
  const outerHeading = document.createElement('h1')
  outerHeading.id = 'title'
  outerHeading.textContent = 'Outer page heading'
  const outerOnly = document.createElement('h2')
  outerOnly.id = 'outer-only'
  outerOnly.textContent = 'Unrelated outer heading'

  const host = document.createElement('div')
  const shadow = host.attachShadow({ mode: 'open' })
  const shadowLabel = document.createElement('span')
  shadowLabel.id = 'title'
  shadowLabel.textContent = 'Card action'
  const labelledButton = document.createElement('button')
  labelledButton.setAttribute('aria-labelledby', 'title')
  const danglingButton = document.createElement('button')
  danglingButton.setAttribute('aria-labelledby', 'outer-only')
  shadow.append(shadowLabel, labelledButton, danglingButton)
  document.body.append(outerHeading, outerOnly, host)

  const matched = grabHoveredPayload(host, { shadow, target: labelledButton })
  const missing = grabHoveredPayload(host, { shadow, target: danglingButton })

  expect(matched.target.accessibility.accessibleName).toBe('Card action')
  expect(missing.target.accessibility.accessibleName).toBeNull()
})
