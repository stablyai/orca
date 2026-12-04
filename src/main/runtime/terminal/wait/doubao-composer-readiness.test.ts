import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { createDraftPasteReadyScanner } from '../../../../shared/agent-launch/startup/readiness/draft-paste-ready-scanner'
import { isKnownReadyPromptBody } from './terminal-wait-detection'

it('waits through the sending-paused composer before delivering the first dispatch', () => {
  const boot = readFileSync(
    new URL('../../__fixtures__/doubao-composer-ready.txt', import.meta.url),
    'utf8'
  )
  const footer = 'Default model · max · C:\\workspace'
  const footerStart = boot.indexOf(footer)
  expect(footerStart).toBeGreaterThan(boot.indexOf('You can type; sending is paused'))
  const scanner = createDraftPasteReadyScanner('doubao-composer-ready')
  for (const chunk of boot.slice(0, footerStart)) {
    expect(scanner.observe(chunk).ready).toBe(false)
  }
  expect([...footer].some((chunk) => scanner.observe(chunk).ready)).toBe(true)
})

it.each([
  [
    'styled drive path',
    '\x1b[39mDefault model\x1b[2m · \x1b[22mMaximum\x1b[2m · \x1b[22mD:\\workspace'
  ],
  ['UNC share', 'Default model · max · \\\\server\\share'],
  ['narrow pane', 'DeepSeek V4.1 Flash · Ma…'],
  ['plan shortcut beside clipped model', 'DeepSeek V4… Ctrl+P plan 1/3']
])('reads a %s footer across PTY chunks', (_, footer) => {
  const scanner = createDraftPasteReadyScanner('doubao-composer-ready')
  const composer =
    '❯  \x1b[2mAsk Doubao to do anything\x1b[22m\r\n─────────────────────────────\r\n  '
  expect(scanner.observe(composer).ready).toBe(false)
  expect([...footer].some((byte) => scanner.observe(byte).ready)).toBe(true)
})

it('waits for the activity row to clear before accepting a clipped footer', () => {
  const scanner = createDraftPasteReadyScanner('doubao-composer-ready')
  const frame = [
    '✦ Responding… (2s • esc to interrupt)',
    '❯  Ask Doubao to do anything',
    '─────────────────────────────',
    '  DeepSeek V4.1 Flash · Ma…'
  ]
  expect([...frame.join('\r\n')].some((byte) => scanner.observe(byte).ready)).toBe(false)
  expect(isKnownReadyPromptBody('', 'doubao', () => frame, false)).toBe(false)
  expect(scanner.observe('\x1b[1;1H\x1b[2K').ready).toBe(true)
  expect(isKnownReadyPromptBody('', 'doubao', () => frame.slice(1), false)).toBe(true)
})
