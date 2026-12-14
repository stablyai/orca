import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const contents = new Map<number, EventEmitter & { isDestroyed: () => boolean }>()
vi.mock('electron', () => ({
  webContents: { fromId: (id: number) => contents.get(id) }
}))

import {
  BROWSER_PASSWORD_FILLED_PAGE_CODE,
  assertBrowserPasswordAgentMayGet,
  assertBrowserPasswordAgentMayMatch,
  assertBrowserPasswordAgentMayRead,
  assertBrowserPasswordAgentMayWait,
  browserPasswordAgentTaint,
  captureUnlessBrowserPasswordAgentFilled,
  claimBrowserPasswordAgentScript,
  clearBrowserPasswordAgentFilled,
  markBrowserPasswordAgentFilled,
  resetBrowserPasswordAgentPageGuardsForTests
} from './browser-password-agent-page-guard'
import { browserPasswordAgentFilledValues } from './browser-password-agent-filled-values'
import { scrubBrowserPasswordReply } from './browser-password-agent-reply-scrub'

// Made up for these tests only.
const FILLED = 'e2e-Vt9kq-lantern-4417-zz'

function tab(id: number): EventEmitter {
  const emitter = Object.assign(new EventEmitter(), { isDestroyed: () => false })
  contents.set(id, emitter)
  return emitter
}

describe('browser password agent page guard', () => {
  beforeEach(() => {
    contents.clear()
    resetBrowserPasswordAgentPageGuardsForTests()
  })

  it('a fresh tab is clean and readable', () => {
    tab(1)
    expect(browserPasswordAgentTaint(1)).toBeNull()
    expect(() => assertBrowserPasswordAgentMayRead(1, '`get value`')).not.toThrow()
  })

  it('eval and wait --fn taint the document until it navigates', () => {
    const page = tab(1)
    claimBrowserPasswordAgentScript(1, 'eval')
    expect(browserPasswordAgentTaint(1)).toMatch(/eval/)
    page.emit('did-navigate')
    expect(browserPasswordAgentTaint(1)).toBeNull()
    claimBrowserPasswordAgentScript(1, 'wait-fn')
    expect(browserPasswordAgentTaint(1)).not.toBeNull()
  })

  it('exec taints the whole tab across navigations', () => {
    const page = tab(2)
    claimBrowserPasswordAgentScript(2, 'exec')
    page.emit('did-navigate')
    expect(browserPasswordAgentTaint(2)).toMatch(/exec/)
  })

  it('after a fill, every get that can return a field value or markup is refused', () => {
    tab(7)
    markBrowserPasswordAgentFilled(7, FILLED)
    // text too: a page script can copy the filled value into a visible element.
    for (const what of ['value', 'html', 'attr', 'text', 'styles', 'something-new']) {
      expect(() => assertBrowserPasswordAgentMayGet(7, what)).toThrow(
        expect.objectContaining({ code: BROWSER_PASSWORD_FILLED_PAGE_CODE })
      )
    }
    for (const what of ['title', 'url', 'count', 'box']) {
      expect(() => assertBrowserPasswordAgentMayGet(7, what)).not.toThrow()
    }
  })

  it('after a fill, a selector that can test a value or text is refused, in get count, is and wait', () => {
    tab(7)
    const filled = expect.objectContaining({ code: BROWSER_PASSWORD_FILLED_PAGE_CODE })
    // One character at a time: React mirrors the typed value into the value attribute.
    const probe = 'input[type=password][value^="a"]'
    expect(() => assertBrowserPasswordAgentMayGet(7, 'count', probe)).not.toThrow()
    markBrowserPasswordAgentFilled(7, FILLED)
    for (const selector of [
      probe,
      'form:has(input[value^="a"])',
      '[data-value*=a]',
      'text=made-up',
      '"made-up"',
      'xpath=//input[starts-with(@value,"a")]',
      '//input',
      'input:has-text("a")'
    ]) {
      expect(() => assertBrowserPasswordAgentMayGet(7, 'count', selector)).toThrow(filled)
      expect(() => assertBrowserPasswordAgentMayGet(7, 'box', selector)).toThrow(filled)
      expect(() => assertBrowserPasswordAgentMayMatch(7, '`is visible`', selector)).toThrow(filled)
      expect(() => assertBrowserPasswordAgentMayMatch(7, '`wait`', selector)).toThrow(filled)
    }
    for (const selector of [
      '@e3',
      'e12',
      'ref=e4',
      'input',
      '#password',
      'form.login > button.primary',
      'li:nth-child(2n+1), li:first-child',
      'input:checked',
      undefined
    ]) {
      expect(() => assertBrowserPasswordAgentMayGet(7, 'count', selector)).not.toThrow()
      expect(() => assertBrowserPasswordAgentMayMatch(7, '`wait`', selector)).not.toThrow()
    }
  })

  it('wait --fn taints, and after a fill a wait on the url, the text or a value selector is refused', () => {
    tab(8)
    assertBrowserPasswordAgentMayWait(8, { fn: '() => true' })
    expect(browserPasswordAgentTaint(8)).not.toBeNull()
    tab(9)
    markBrowserPasswordAgentFilled(9, FILLED)
    const filled = expect.objectContaining({ code: BROWSER_PASSWORD_FILLED_PAGE_CODE })
    for (const condition of [
      { fn: '() => true' },
      { url: '**/made-up*' },
      { text: 'made-up' },
      { selector: '[value^="a"]' }
    ]) {
      expect(() => assertBrowserPasswordAgentMayWait(9, condition)).toThrow(filled)
    }
    for (const condition of [{ selector: '#password' }, {}, undefined]) {
      expect(() => assertBrowserPasswordAgentMayWait(9, condition)).not.toThrow()
    }
  })

  it('after a fill, script and value reads are refused until a new document loads', async () => {
    // The new document answers that Orca did not fill it.
    resetBrowserPasswordAgentPageGuardsForTests(async () => false)
    const page = tab(3)
    markBrowserPasswordAgentFilled(3, FILLED)
    for (const kind of ['eval', 'exec', 'wait-fn'] as const) {
      expect(() => claimBrowserPasswordAgentScript(3, kind)).toThrow(
        expect.objectContaining({ code: BROWSER_PASSWORD_FILLED_PAGE_CODE })
      )
    }
    expect(() => assertBrowserPasswordAgentMayRead(3, '`get value`')).toThrow(
      expect.objectContaining({ code: BROWSER_PASSWORD_FILLED_PAGE_CODE })
    )
    // A refused script does not taint: nothing ran.
    expect(browserPasswordAgentTaint(3)).toBeNull()
    page.emit('did-navigate')
    await vi.waitFor(() =>
      expect(() => assertBrowserPasswordAgentMayRead(3, '`get value`')).not.toThrow()
    )
    expect(() => claimBrowserPasswordAgentScript(3, 'eval')).not.toThrow()
  })

  it('clearing the fill re-allows reads (preload wrote no password)', () => {
    tab(4)
    const fill = markBrowserPasswordAgentFilled(4, FILLED)
    clearBrowserPasswordAgentFilled(4, fill)
    expect(() => assertBrowserPasswordAgentMayRead(4, '`get value`')).not.toThrow()
  })

  it("one fill's no-write answer leaves another fill on the page protected", () => {
    tab(8)
    const first = markBrowserPasswordAgentFilled(8, FILLED)
    const second = markBrowserPasswordAgentFilled(8, FILLED)
    clearBrowserPasswordAgentFilled(8, first)
    expect(() => assertBrowserPasswordAgentMayRead(8, '`get value`')).toThrow(
      expect.objectContaining({ code: BROWSER_PASSWORD_FILLED_PAGE_CODE })
    )
    clearBrowserPasswordAgentFilled(8, second)
    expect(() => assertBrowserPasswordAgentMayRead(8, '`get value`')).not.toThrow()
  })

  it("keeps a fill's value for scrubbing through new documents, a no-write answer and the tab closing", () => {
    const page = tab(20)
    const other = tab(21)
    const fill = markBrowserPasswordAgentFilled(20, FILLED)
    markBrowserPasswordAgentFilled(21, 'e2e-Qx3mw-harbor-8820-yy')
    clearBrowserPasswordAgentFilled(20, fill)
    page.emit('did-navigate')
    const both = ['e2e-Qx3mw-harbor-8820-yy', FILLED].sort((a, b) => b.length - a.length)
    expect(browserPasswordAgentFilledValues()).toEqual(both)
    // The page may have copied the value into another tab, and a reply may still be on its way.
    page.emit('destroyed')
    other.emit('destroyed')
    expect(browserPasswordAgentFilledValues()).toEqual(both)
    expect(scrubBrowserPasswordReply({ title: `Copied ${FILLED}` })).toEqual({
      title: 'Copied [redacted]'
    })
  })

  it('refuses an agent capture before it starts on a filled page, and drops one a fill lands during', async () => {
    tab(22)
    const capture = vi.fn(async () => 'pixels')
    await expect(
      captureUnlessBrowserPasswordAgentFilled(22, '`screenshot`', capture)
    ).resolves.toBe('pixels')

    markBrowserPasswordAgentFilled(22, FILLED)
    await expect(
      captureUnlessBrowserPasswordAgentFilled(22, '`screenshot`', capture)
    ).rejects.toMatchObject({
      code: BROWSER_PASSWORD_FILLED_PAGE_CODE,
      message: expect.stringContaining('`screenshot` is blocked')
    })
    expect(capture).toHaveBeenCalledTimes(1)

    tab(23)
    await expect(
      captureUnlessBrowserPasswordAgentFilled(23, '`pdf`', async () => {
        markBrowserPasswordAgentFilled(23, FILLED)
        return 'pdf bytes'
      })
    ).rejects.toMatchObject({ code: BROWSER_PASSWORD_FILLED_PAGE_CODE })
  })

  it('keeps tabs apart', () => {
    tab(5)
    tab(6)
    markBrowserPasswordAgentFilled(5, FILLED)
    expect(() => claimBrowserPasswordAgentScript(6, 'eval')).not.toThrow()
  })

  describe('a document shown again after a fill (back/forward cache)', () => {
    type Answer = (vaultFilled: boolean | null) => void
    let asked: { id: number; answer: Answer }[]
    beforeEach(() => {
      asked = []
      resetBrowserPasswordAgentPageGuardsForTests(
        (id) => new Promise<boolean | null>((resolve) => asked.push({ id, answer: resolve }))
      )
    })
    const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
    const refused = (id: number): boolean => {
      try {
        assertBrowserPasswordAgentMayRead(id, '`get value`')
        return false
      } catch {
        return true
      }
    }

    it('asks nothing in a tab that never had a fill', () => {
      const page = tab(10)
      claimBrowserPasswordAgentScript(10, 'eval')
      page.emit('did-navigate')
      expect(asked).toEqual([])
      expect(refused(10)).toBe(false)
    })

    it('refuses reads and script while the check is out, with a try-again message', () => {
      const page = tab(11)
      markBrowserPasswordAgentFilled(11, FILLED)
      page.emit('did-navigate')
      expect(asked.map((entry) => entry.id)).toEqual([11])
      expect(() => claimBrowserPasswordAgentScript(11, 'eval')).toThrow(
        expect.objectContaining({
          code: BROWSER_PASSWORD_FILLED_PAGE_CODE,
          message: expect.stringMatching(/Try again/)
        })
      )
      expect(refused(11)).toBe(true)
    })

    it('blocks again when the document says Orca filled it', async () => {
      const page = tab(12)
      markBrowserPasswordAgentFilled(12, FILLED)
      page.emit('did-navigate')
      asked[0].answer(true)
      await flush()
      expect(() => claimBrowserPasswordAgentScript(12, 'wait-fn')).toThrow(
        expect.objectContaining({
          code: BROWSER_PASSWORD_FILLED_PAGE_CODE,
          message: expect.stringMatching(/filled a saved password into it/)
        })
      )
      // Leaving that document again asks the next one too.
      page.emit('did-navigate')
      expect(asked).toHaveLength(2)
      asked[1].answer(false)
      await flush()
      expect(refused(12)).toBe(false)
    })

    it('frees the tab when the document says no', async () => {
      const page = tab(13)
      markBrowserPasswordAgentFilled(13, FILLED)
      page.emit('did-navigate')
      asked[0].answer(false)
      await flush()
      expect(refused(13)).toBe(false)
    })

    it('asks once more when the document does not answer, and stays blocked if it still does not', async () => {
      const page = tab(17)
      markBrowserPasswordAgentFilled(17, FILLED)
      page.emit('did-navigate')
      asked[0].answer(null)
      await flush()
      expect(asked.map((entry) => entry.id)).toEqual([17, 17])
      expect(refused(17)).toBe(true)
      asked[1].answer(null)
      await flush()
      expect(asked).toHaveLength(2)
      expect(() => claimBrowserPasswordAgentScript(17, 'eval')).toThrow(
        expect.objectContaining({
          code: BROWSER_PASSWORD_FILLED_PAGE_CODE,
          message: expect.stringMatching(/did not answer.*loads another page/)
        })
      )
      // The next document that says no frees the tab, so a slow page cannot lock it for good.
      page.emit('did-navigate')
      asked[2].answer(false)
      await flush()
      expect(refused(17)).toBe(false)
    })

    it('takes the second answer when the first goes unanswered', async () => {
      const page = tab(18)
      markBrowserPasswordAgentFilled(18, FILLED)
      page.emit('did-navigate')
      asked[0].answer(null)
      await flush()
      asked[1].answer(true)
      await flush()
      expect(() => claimBrowserPasswordAgentScript(18, 'eval')).toThrow(
        expect.objectContaining({
          message: expect.stringMatching(/filled a saved password into it/)
        })
      )
      page.emit('did-navigate')
      asked[2].answer(null)
      await flush()
      asked[3].answer(false)
      await flush()
      expect(refused(18)).toBe(false)
    })

    it('ignores an answer about a document the tab already left', async () => {
      const page = tab(14)
      markBrowserPasswordAgentFilled(14, FILLED)
      page.emit('did-navigate')
      page.emit('did-navigate')
      asked[0].answer(false)
      await flush()
      expect(refused(14)).toBe(true)
      asked[1].answer(true)
      await flush()
      expect(refused(14)).toBe(true)
    })

    it('a fill during the check is not undone by the old answer', async () => {
      const page = tab(15)
      markBrowserPasswordAgentFilled(15, FILLED)
      page.emit('did-navigate')
      markBrowserPasswordAgentFilled(15, FILLED)
      asked[0].answer(false)
      await flush()
      expect(refused(15)).toBe(true)
    })

    it('a failed check keeps this page blocked, until the tab loads one that says no', async () => {
      let calls = 0
      resetBrowserPasswordAgentPageGuardsForTests(() =>
        ++calls <= 2 ? Promise.reject(new Error('gone')) : Promise.resolve(false)
      )
      const page = tab(16)
      markBrowserPasswordAgentFilled(16, FILLED)
      page.emit('did-navigate')
      await flush()
      await flush()
      expect(calls).toBe(2)
      expect(refused(16)).toBe(true)
      page.emit('did-navigate')
      await flush()
      expect(refused(16)).toBe(false)
    })
  })
})
