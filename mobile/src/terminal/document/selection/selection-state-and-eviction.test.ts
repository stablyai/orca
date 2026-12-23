// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { expect, it } from 'vitest'
import { createTerminalDocumentScope } from '../document-scope'
import type { TerminalDocumentTerminal } from '../document-terminal-shape'
import { attachTermObservers } from '../engine/term-observers'
import { initialOscLinkAtCell } from '../surface-input/osc-link-tap'
import { resizeTerminal } from '../viewport/resize-terminal'
import { repositionOverlay } from './selection-overlay'

const ROW_PX = 15
const SCREEN_ROWS = 4
const numbered = (count: number) => Array.from({ length: count }, (_, n) => `${n}\r\n`).join('')

// The phone's terminal: 10 columns, 4 rows on screen and 6 rows of scrollback.
async function selectRow(before: string, text: string) {
  const term = new Terminal({
    cols: 10,
    rows: SCREEN_ROWS,
    scrollback: 6,
    allowProposedApi: true
  })
  const write = (data: string) => new Promise<void>((done) => term.write(data, done))
  const posted: string[] = []
  const scope = createTerminalDocumentScope({
    postToHost: (message) => posted.push(JSON.stringify(message)),
    viewportRect: () => ({ left: 0, top: 0, width: 100, height: SCREEN_ROWS * ROW_PX })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shape is xterm's own, except that `getCell` takes back the cell xterm allocated and the document declares only the members it reads on one.
  scope.term = term as unknown as TerminalDocumentTerminal
  scope.selectionOverlay = document.createElement('div')
  scope.handleStart = document.createElement('div')
  scope.handleEnd = document.createElement('div')
  scope.selMenu = document.createElement('div')
  attachTermObservers(scope)
  await write(before)
  const buffer = term.buffer.active
  const row = Array.from({ length: buffer.length }, (_, n) => n).findLast(
    (n) => buffer.getLine(n)?.translateToString(true) === text
  )!
  scope.selMode = 'select'
  scope.sel = { anchor: { col: 0, row }, focus: { col: 3, row }, activeHandle: null }
  repositionOverlay(scope)
  scope.initialOscLinks = [{ uri: 'https://a.dev/', row, startCol: 0, endCol: 4, text }]
  scope.initialOscLinkEvictionReady = true
  return {
    write,
    queue: (data: string) => term.write(data),
    posted: () => posted.join(),
    mode: () => scope.selMode,
    resize: (cols: number, rows = SCREEN_ROWS) => resizeTerminal(scope, cols, rows),
    endText: () => scope.sel && buffer.getLine(scope.sel.focus.row)?.translateToString(true),
    linkOnSelection: () => scope.sel && initialOscLinkAtCell(scope, scope.sel.anchor.row, 0),
    selected: () => scope.sel && buffer.getLine(scope.sel.anchor.row)?.translateToString(true),
    async handleTop() {
      await new Promise((done) => requestAnimationFrame(done))
      return scope.handleStart!.style.top
    }
  }
}

it('keeps the handles on the selected text when new output scrolls it up', async () => {
  const phone = await selectRow('a\r\nb\r\npick', 'pick')
  expect(await phone.handleTop()).toBe('30px')
  await phone.write('\r\nc\r\nd')
  expect(phone.selected()).toBe('pick')
  expect(await phone.handleTop()).toBe('15px')
})

it('keeps the selection when a screen that was cleared is redrawn', async () => {
  const phone = await selectRow(`${numbered(20)}\x1b[H\x1b[2J\x1b[3Jpick`, 'pick')
  await phone.write('\r\nc\r\nd')
  expect(phone.selected()).toBe('pick')
})

it('follows the selected text when wrapped output drops rows from a full buffer', async () => {
  const phone = await selectRow(`${numbered(20)}pick`, 'pick')
  await phone.write(`\r\n${'x'.repeat(30)}`)
  expect(phone.selected()).toBe('pick')
})

it('keeps the selection and its link when a narrower terminal wraps a full buffer', async () => {
  const phone = await selectRow(`${'abcdefghij\r\n'.repeat(9)}pick`, 'pick')
  phone.resize(5)
  expect([phone.selected(), phone.endText()]).toEqual(['pick', 'pick'])
  expect(phone.linkOnSelection()).toEqual({ kind: 'url', url: 'https://a.dev/' })
})

it.each([
  [
    'a scroll region above it scrolls',
    `${numbered(20)}pick`,
    '\x1b[1;2r\x1b[2;1Ha\r\nb\r\nc',
    '45px'
  ],
  ['a row is inserted above it', 'a\r\npick', '\x1b[H\x1b[L', '30px'],
  ['a row above it is deleted', 'a\r\npick', '\x1b[H\x1b[M', '0px']
])(
  'keeps the selection, its handles and its link when %s',
  async (_change, before, output, top) => {
    const phone = await selectRow(before, 'pick')
    await phone.write(output)
    expect([phone.selected(), phone.endText()]).toEqual(['pick', 'pick'])
    expect(await phone.handleTop()).toBe(top)
    expect(phone.linkOnSelection()).toEqual({ kind: 'url', url: 'https://a.dev/' })
  }
)

it('follows rows dropped by a lower height or queued output during a resize', async () => {
  const shorter = await selectRow(`${numbered(20)}pick`, 'pick')
  shorter.resize(9, 3)
  expect(shorter.selected()).toBe('pick')
  expect(shorter.linkOnSelection()).not.toBeNull()

  const busy = await selectRow(`${numbered(20)}pick`, 'pick')
  busy.queue('\r\nc\r\nd')
  busy.resize(9)
  expect(busy.selected()).toBe('pick')
  expect(busy.linkOnSelection()).not.toBeNull()
})

it('ends the selection without an eviction notice when a full-screen program opens', async () => {
  const phone = await selectRow(`${numbered(20)}pick`, 'pick')
  await phone.write(`\x1b[?1049h${'x'.repeat(200)}`)
  expect(phone.mode()).toBe('navigate')
  expect(phone.posted()).not.toContain('selection-evicted')
})
