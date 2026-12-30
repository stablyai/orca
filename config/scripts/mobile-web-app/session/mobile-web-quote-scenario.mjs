/** Quoting a reply, whole or in part, must place the caret after the quote and keep typed text. */
export async function quoteIntoDraft({ page, post, settle }, reply) {
  const visible = (locator) => locator.locator('visible=true').first()
  const button = (name) => visible(page.getByRole('button', { name, exact: true }))
  const field = visible(page.locator('.ProseMirror'))
  const draftHolds = async (text) => {
    await settle()
    // The field draws each line of the draft as one paragraph, blank lines included.
    const held = (await field.locator(':scope > p').allTextContents()).join('\n')
    if (held !== text) {
      throw new Error(`Draft holds ${JSON.stringify(held)}, not ${JSON.stringify(text)}`)
    }
  }
  const openSheet = async (text) => {
    await visible(page.getByText(text)).click({ delay: 800 })
    await button('Select text').waitFor()
    await settle()
  }
  const selectWords = async (words) => {
    await openSheet(reply)
    await button('Select text').click()
    await button('Close').waitFor()
    await settle()
    // The Select text screen is the last drawn copy of the reply.
    await page
      .getByText(reply)
      .last()
      .evaluate((node, wanted) => {
        const text = node.firstChild
        const start = text.data.indexOf(wanted)
        getSelection().setBaseAndExtent(text, start, text, start + wanted.length)
      }, words)
    await button('Quote').waitFor()
  }
  const clearDraft = async () => {
    await field.click()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    await draftHolds('')
    await field.evaluate((node) => node.blur())
  }

  // Empty unfocused composer: Message -> Quote must focus and place caret after the quote.
  await openSheet(reply)
  await button('Quote').click()
  await button('Select text').waitFor({ state: 'detached' })
  await settle()
  await page.keyboard.type('why?')
  await draftHolds(`> ${reply}\n\nwhy?`)

  // Empty unfocused composer: Select text -> Quote must focus and place caret after the quote.
  await clearDraft()
  await selectWords('请调高内存上限')
  await button('Quote').click()
  await button('Close').waitFor({ state: 'detached' })
  await settle()
  await page.keyboard.type('follow up')
  await draftHolds('> 请调高内存上限\n\nfollow up')

  // Empty unfocused composer: inline selection in a selectable code block -> selection-quote-tab.
  await clearDraft()
  await visible(page.getByText('kubectl describe pod api')).evaluate((node) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
      const start = current.data.indexOf('kubectl describe pod api')
      if (start !== -1) {
        getSelection().setBaseAndExtent(
          current,
          start,
          current,
          start + 'kubectl describe pod api'.length
        )
        return
      }
    }
    throw new Error('Could not find selectable code text to quote')
  })
  await visible(page.getByTestId('selection-quote-tab')).waitFor()
  await visible(page.getByTestId('selection-quote-tab')).click()
  await settle()
  await page.keyboard.type('which pod?')
  await draftHolds('> ```\n> kubectl describe pod api\n> ```\n\nwhich pod?')

  // Existing draft with caret at start: quoting must preserve the draft and place caret after the quote.
  await clearDraft()
  await field.click()
  await field.pressSequentially('typed first')
  await page.keyboard.press('Home')

  const bothQuoted = `typed first\n\n> ${reply}\n\n> 请调高内存上限\n\n`
  await openSheet(reply)
  await button('Quote').click()
  await button('Select text').waitFor({ state: 'detached' })
  await draftHolds(`typed first\n\n> ${reply}\n\n`)

  await selectWords('请调高内存上限')
  await button('Quote').click()
  await button('Close').waitFor({ state: 'detached' })
  await draftHolds(bothQuoted)
  await page.keyboard.type('after both')
  await draftHolds(`${bothQuoted}after both`)

  await selectWords('OOMKilled')
  await post({ type: 'back' })
  await button('Close').waitFor({ state: 'detached' })
  await draftHolds(`${bothQuoted}after both`)

  await openSheet('why is my deploy failing?')
  if (await button('Quote').count()) {
    throw new Error('Your own message offers Quote')
  }
  await post({ type: 'back' })
  await button('Select text').waitFor({ state: 'detached' })
}
