// @vitest-environment happy-dom
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import {
  BROWSER_ANNOTATION_VIEWPORT_MESSAGE_PREFIX,
  BROWSER_GRAB_SELECTED_ATTRIBUTE,
  buildBrowserAnnotationViewportBridgeScript
} from '../../../shared/browser/annotations/browser-annotation-viewport-bridge'
import { createBrowserGuestPickerAuthority } from '../../../preload/browser/element-grab/browser-guest-picker-authority'
import { clampGrabPayload } from './browser-grab-payload'
import { executeGrabScript, requestGrabExecution } from './grab-guest-execution'
import { GRAB_GUEST_ARM_SCRIPT } from './grab-guest-script'
import { isPickedElementPresent, retainPickedElement } from './grab-picked-element'
import { attachGrabExecutionTransport } from './testing/grab-execution-transport-fixture'

// happy-dom has no layout, so boxes and hit tests are stubbed; frame offsets come from these numbers.
const attachShadow = HTMLElement.prototype.attachShadow
afterEach(() => {
  HTMLElement.prototype.attachShadow = attachShadow
  document.body.replaceChildren()
  for (const host of document.querySelectorAll('#__orca-grab-host')) {
    host.remove()
  }
})

function trusted<T extends Event>(event: T): T {
  Object.defineProperty(event, 'isTrusted', { configurable: true, value: true })
  return event
}

function box(element: Element, x: number, y: number, width: number, height: number): void {
  element.getBoundingClientRect = () => DOMRect.fromRect({ x, y, width, height })
}

async function sameOriginFrame(parent: Document, html: string): Promise<HTMLIFrameElement> {
  const frame = parent.createElement('iframe')
  frame.setAttribute('srcdoc', html)
  parent.body.append(frame)
  await vi.waitFor(() => expect(frame.contentDocument?.body?.firstElementChild).toBeTruthy())
  // happy-dom does not link a frame's window back to its element as Chromium does.
  Object.defineProperty(frame.contentWindow, 'frameElement', { value: frame })
  return frame
}

function hitOnlyAt(doc: Document, x: number, y: number, hit: Element): void {
  doc.elementFromPoint = (atX: number, atY: number) =>
    atX === x && atY === y ? hit : doc.documentElement
}

function armedGuest() {
  HTMLElement.prototype.showPopover ??= () => {}
  HTMLElement.prototype.hidePopover ??= () => {}
  const authority = createBrowserGuestPickerAuthority(() => true)
  const fixture = attachGrabExecutionTransport(
    Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      executeJavaScript: async (code: string) =>
        new Function(code.trim().startsWith('(') ? `return ${code}` : code)()
    }),
    authority
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture implements the execution transport surface.
  return { authority, guest: fixture as unknown as Electron.WebContents }
}

function hoverRead(guest: Electron.WebContents) {
  return requestGrabExecution(guest, '', {
    capturePick: 'hover',
    overlayAction: { action: 'extractHover' }
  })
}

it('picks the control inside a same-origin iframe, boxed in the top viewport, on hover and click', async () => {
  const frame = await sameOriginFrame(
    document,
    "<!doctype html><button id='inside'>Embedded control</button>"
  )
  frame.style.cssText = 'border: 3px solid black; padding: 5px'
  const inner = frame.contentDocument!
  const button = inner.getElementById('inside')!
  box(frame, 100, 50, 300, 200)
  box(button, 10, 20, 80, 30)
  hitOnlyAt(document, 150, 100, frame)
  // Pointer (150, 100) minus the frame's box (100, 50), border (3) and padding (5).
  hitOnlyAt(inner, 42, 42, button)
  window.scrollTo(0, 400)

  const overlay: { root: ShadowRoot | null } = { root: null }
  HTMLElement.prototype.attachShadow = function (init) {
    const root = attachShadow.call(this, init)
    if (this.id === '__orca-grab-host') {
      overlay.root = root
    }
    return root
  }
  const { guest } = armedGuest()
  await expect(
    executeGrabScript(guest, GRAB_GUEST_ARM_SCRIPT, { overlayControl: true })
  ).resolves.toBe(true)
  window.dispatchEvent(trusted(new MouseEvent('mousemove', { clientX: 150, clientY: 100 })))

  const rectViewport = { x: 118, y: 78, width: 80, height: 30 }
  await expect(hoverRead(guest)).resolves.toMatchObject({
    ok: true,
    value: { target: { tagName: 'button', selector: 'button#inside', rectViewport } }
  })
  const highlight = overlay.root?.firstElementChild?.firstElementChild
  if (!(highlight instanceof HTMLElement)) {
    throw new Error('Missing highlight box')
  }
  const { left, top, width, height } = highlight.style
  expect({ left, top, width, height }).toEqual({
    left: '118px',
    top: '78px',
    width: '80px',
    height: '30px'
  })

  const pick = requestGrabExecution(guest, '', {
    selection: true,
    capturePick: 'held',
    overlayAction: { action: 'awaitClick' }
  })
  await vi.waitFor(() =>
    expect(
      document.querySelector('#__orca-grab-host')?.hasAttribute('data-orca-grab-awaiting')
    ).toBe(true)
  )
  window.dispatchEvent(trusted(new MouseEvent('click', { clientX: 150, clientY: 100, detail: 1 })))
  await expect(pick).resolves.toMatchObject({
    ok: true,
    value: {
      target: {
        tagName: 'button',
        textSnippet: 'Embedded control',
        rectViewport,
        rectPage: { x: 118, y: 478, width: 80, height: 30 }
      }
    }
  })
  expect(button.hasAttribute(BROWSER_GRAB_SELECTED_ATTRIBUTE)).toBe(true)
  await expect(executeGrabScript(guest, '', { clean: true })).resolves.toBe(true)
})

it('enters nested same-origin iframes and an open shadow root inside one', async () => {
  const outer = await sameOriginFrame(document, '<!doctype html><p>outer</p>')
  const outerDoc = outer.contentDocument!
  const nested = await sameOriginFrame(outerDoc, '<!doctype html><div id="host"></div>')
  nested.style.cssText = 'border: 2px solid black'
  const nestedDoc = nested.contentDocument!
  const shadowHost = nestedDoc.getElementById('host')!
  const shadow = shadowHost.attachShadow({ mode: 'open' })
  const button = nestedDoc.createElement('button')
  button.textContent = 'Shadowed'
  shadow.append(button)
  box(outer, 20, 10, 400, 300)
  box(nested, 30, 40, 200, 100)
  box(button, 5, 6, 50, 20)
  hitOnlyAt(document, 90, 80, outer)
  hitOnlyAt(outerDoc, 70, 70, nested)
  hitOnlyAt(nestedDoc, 38, 28, shadowHost)
  shadow.elementFromPoint = (x: number, y: number) => (x === 38 && y === 28 ? button : null)

  const { guest } = armedGuest()
  await executeGrabScript(guest, GRAB_GUEST_ARM_SCRIPT, { overlayControl: true })
  window.dispatchEvent(trusted(new MouseEvent('mousemove', { clientX: 90, clientY: 80 })))
  await expect(hoverRead(guest)).resolves.toMatchObject({
    ok: true,
    value: {
      target: { tagName: 'button', rectViewport: { x: 57, y: 58, width: 50, height: 20 } }
    }
  })
  await executeGrabScript(guest, '', { clean: true })
})

it('stops at a cross-origin iframe without throwing', async () => {
  const blocked = document.createElement('iframe')
  Object.defineProperty(blocked, 'contentDocument', {
    get: () => {
      throw new DOMException('Blocked a frame', 'SecurityError')
    }
  })
  const hidden = document.createElement('iframe')
  Object.defineProperty(hidden, 'contentDocument', { value: null })
  blocked.id = 'blocked'
  hidden.id = 'hidden'
  for (const frame of [blocked, hidden]) {
    frame.setAttribute('srcdoc', '<p></p>')
  }
  document.body.append(blocked, hidden)

  const { guest } = armedGuest()
  await executeGrabScript(guest, GRAB_GUEST_ARM_SCRIPT, { overlayControl: true })
  for (const frame of [blocked, hidden]) {
    document.elementFromPoint = () => frame
    window.dispatchEvent(trusted(new MouseEvent('mousemove', { clientX: 5, clientY: 5 })))
    await expect(hoverRead(guest)).resolves.toMatchObject({
      ok: true,
      value: { target: { tagName: 'iframe', selector: `iframe#${frame.id}` } }
    })
  }
  await executeGrabScript(guest, '', { clean: true })
})

it('accepts connected same-origin frame targets in the preload and rejects detached or adopted ones', async () => {
  const frame = await sameOriginFrame(document, "<!doctype html><button id='inside'>x</button>")
  const button = frame.contentDocument!.getElementById('inside')!
  box(frame, 100, 50, 300, 200)
  box(button, 10, 20, 80, 30)
  const authority = createBrowserGuestPickerAuthority(() => true)!
  const rect = { x: 110, y: 70, width: 80, height: 30 }

  expect(authority.present(button)).toBe(true)
  expect(authority.snapshot(button)).toMatchObject(rect)
  expect(authority.trustedTarget(button, { selector: 'page' })).toEqual({
    selector: 'page',
    tagName: 'button',
    rectViewport: rect
  })

  const other = document.implementation.createHTMLDocument()
  other.body.append(other.adoptNode(button))
  expect(authority.present(button)).toBe(false)
  expect(authority.snapshot(button)).toBe(false)
  expect(authority.trustedTarget(button, {})).toBeNull()

  const second = await sameOriginFrame(document, "<!doctype html><button id='again'>x</button>")
  const again = second.contentDocument!.getElementById('again')!
  expect(authority.present(again)).toBe(true)
  second.remove()
  expect(authority.present(again)).toBe(false)
})

it('rejects a retained pick adopted into a connected same-origin iframe', async () => {
  const topButton = document.createElement('button')
  topButton.id = 'top-btn'
  topButton.textContent = 'Top'
  document.body.append(topButton)
  box(topButton, 10, 10, 80, 30)
  hitOnlyAt(document, 20, 20, topButton)

  const frame = await sameOriginFrame(document, '<!doctype html><div id="slot"></div>')
  const { guest } = armedGuest()
  await expect(
    executeGrabScript(guest, GRAB_GUEST_ARM_SCRIPT, { overlayControl: true })
  ).resolves.toBe(true)

  const pick = requestGrabExecution(guest, '', {
    selection: true,
    capturePick: 'held',
    overlayAction: { action: 'awaitClick' }
  })
  await vi.waitFor(() =>
    expect(
      document.querySelector('#__orca-grab-host')?.hasAttribute('data-orca-grab-awaiting')
    ).toBe(true)
  )
  window.dispatchEvent(trusted(new MouseEvent('click', { clientX: 20, clientY: 20, detail: 1 })))
  const execution = await pick
  const payload = execution.ok ? clampGrabPayload(execution.value) : null
  const selectionId = payload?.page.selectionId
  if (!selectionId) {
    throw new Error('Missing selectionId')
  }
  await expect(retainPickedElement(guest, selectionId)).resolves.toBe(true)
  await expect(isPickedElementPresent(guest, selectionId)).resolves.toBe(true)

  // Moving the picked node into a connected same-origin iframe changes its ownerDocument.
  const frameDoc = frame.contentDocument!
  frameDoc.body.append(frameDoc.adoptNode(topButton))
  await expect(isPickedElementPresent(guest, selectionId)).resolves.toBe(false)
  await expect(
    requestGrabExecution(guest, '', { pick: { operation: 'snapshot', selectionId } })
  ).resolves.toEqual({ ok: true, value: false })
  await expect(executeGrabScript(guest, '', { clean: true })).resolves.toBe(true)
})

it('enters an open shadow root hosted on an iframe body while keeping blank space as the iframe', async () => {
  const frame = await sameOriginFrame(document, '<!doctype html><span>seed</span>')
  const frameDoc = frame.contentDocument!
  const bodyShadow = frameDoc.body.attachShadow({ mode: 'open' })
  const button = frameDoc.createElement('button')
  button.id = 'in-body-shadow'
  button.textContent = 'Body shadow'
  bodyShadow.append(button)
  box(frame, 40, 20, 200, 120)
  box(button, 15, 25, 60, 24)

  hitOnlyAt(document, 70, 55, frame)
  hitOnlyAt(frameDoc, 30, 35, frameDoc.body)
  let shadowHit: Element | null = button
  bodyShadow.elementFromPoint = (x: number, y: number) => (x === 30 && y === 35 ? shadowHit : null)

  const { guest } = armedGuest()
  await executeGrabScript(guest, GRAB_GUEST_ARM_SCRIPT, { overlayControl: true })
  window.dispatchEvent(trusted(new MouseEvent('mousemove', { clientX: 70, clientY: 55 })))
  await expect(hoverRead(guest)).resolves.toMatchObject({
    ok: true,
    value: {
      target: {
        tagName: 'button',
        selector: 'button#in-body-shadow',
        rectViewport: { x: 55, y: 45, width: 60, height: 24 }
      }
    }
  })

  // Blank space inside the body shadow root still resolves to the iframe itself.
  shadowHit = null
  window.dispatchEvent(trusted(new MouseEvent('mousemove', { clientX: 70, clientY: 55 })))
  await expect(hoverRead(guest)).resolves.toMatchObject({
    ok: true,
    value: { target: { tagName: 'iframe' } }
  })
  await executeGrabScript(guest, '', { clean: true })
})

it("updates Annotate's target on ancestor frame resize and drops it when the frame is removed", async () => {
  const frame = await sameOriginFrame(document, "<!doctype html><button id='inside'>x</button>")
  const button = frame.contentDocument!.getElementById('inside')!
  box(frame, 100, 50, 300, 200)
  box(button, 10, 20, 80, 30)
  button.setAttribute(BROWSER_GRAB_SELECTED_ATTRIBUTE, 'selection-1')
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
  const token = 'frame-bridge-token-0001'
  const run = (enabled: boolean): unknown =>
    new Function(
      `return ${buildBrowserAnnotationViewportBridgeScript({
        enabled,
        emitViewport: true,
        markers: [],
        selectionId: 'selection-1',
        token
      })}`
    )()
  const prefix = `${BROWSER_ANNOTATION_VIEWPORT_MESSAGE_PREFIX}${token}:`
  const lastReport = () => JSON.parse(String(debug.mock.calls.at(-1)?.[0]).slice(prefix.length))
  try {
    run(true)
    await vi.waitFor(() => expect(debug).toHaveBeenCalled())
    expect(lastReport().target).toEqual({ x: 110, y: 70, width: 80, height: 30 })

    // Widening the iframe shifts a right-aligned button without resizing the button itself.
    const callsBeforeResize = debug.mock.calls.length
    box(button, 90, 20, 80, 30)
    frame.contentWindow!.dispatchEvent(new Event('resize'))
    await vi.waitFor(() => expect(debug.mock.calls.length).toBeGreaterThan(callsBeforeResize))
    expect(lastReport().target).toEqual({ x: 190, y: 70, width: 80, height: 30 })

    // Removing the iframe must drop the target instead of projecting iframe-local coordinates.
    const callsBeforeRemove = debug.mock.calls.length
    frame.remove()
    window.dispatchEvent(new Event('scroll'))
    await vi.waitFor(() => expect(debug.mock.calls.length).toBeGreaterThan(callsBeforeRemove))
    expect(lastReport().target).toBeNull()
  } finally {
    run(false)
    debug.mockRestore()
  }
})
