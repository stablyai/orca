import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createDraftPasteReadyScanner } from '#shared/agent-launch/startup/readiness/draft-paste-ready-scanner'

const fixture = (name: string): string =>
  readFileSync(join(__dirname, '../../../../main/runtime/__fixtures__', name), 'utf8')

it('keeps a ZCode composer ready when its synchronized frame completes', () => {
  const screen = fixture('zcode-app-cli-composer-ready.txt')
  const frameStart = screen.indexOf('\x1b[?2026h\x1b[2J')
  const frameEnd = screen.indexOf('\x1b[?2026l', frameStart)
  const scanner = createDraftPasteReadyScanner('zcode-composer-prompt')

  expect(scanner.observe(screen.slice(0, frameEnd))).toEqual({
    ready: true,
    armQuietTimer: false
  })
  // The frame end completes a render, so the earlier hit still counts.
  expect(scanner.observe(screen.slice(frameEnd)).ready).toBe(false)
})

it('keeps a ZCode composer ready when the whole launch screen arrives at once', () => {
  expect(
    createDraftPasteReadyScanner('zcode-composer-prompt').observe(
      fixture('zcode-app-cli-composer-ready.txt')
    )
  ).toEqual({
    ready: true,
    armQuietTimer: false
  })
})
