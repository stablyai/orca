const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Rows far from the viewport aren't mounted, so step down until the words are, then settle on them,
 *  `above` px below the top. */
export async function scrollSampleChatTo(
  frame: HTMLElement,
  row?: string,
  above = 72
): Promise<void> {
  await settle(200)
  const scroller = frame.querySelector<HTMLElement>('[data-native-chat-scroll]')
  if (!scroller) {
    throw new Error('The sample chat has no scroller')
  }
  if (!row) {
    scroller.scrollTop = scroller.scrollHeight
    await settle(400)
    scroller.scrollTop = scroller.scrollHeight
    await settle(200)
    return
  }
  const find = (): HTMLElement | undefined =>
    [...scroller.querySelectorAll<HTMLElement>('p, button, span')].find((element) =>
      element.textContent?.startsWith(row)
    )
  scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }))
  scroller.scrollTop = 0
  await settle(150)
  while (!find() && scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1) {
    scroller.scrollTop += scroller.clientHeight / 2
    await settle(80)
  }
  for (let pass = 0; pass < 3; pass += 1) {
    const found = find()
    if (!found) {
      throw new Error(`No row starts with "${row}"`)
    }
    scroller.scrollTop +=
      found.getBoundingClientRect().top - scroller.getBoundingClientRect().top - above
    await settle(200)
  }
}

export async function pressInSampleChat(frame: HTMLElement, selector: string): Promise<void> {
  // A menu draws outside the frame.
  const target =
    frame.querySelector<HTMLElement>(selector) ??
    frame.ownerDocument.querySelector<HTMLElement>(selector)
  if (!target) {
    throw new Error(`Nothing to press at ${selector}`)
  }
  // A menu button opens on the press, not the click.
  target.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true }))
  target.click()
  await settle(500)
}
