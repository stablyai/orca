import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { isGrowthEnforced } from './growth-rule-scope.mjs'

let directory
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'orca-growth-scope-'))
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

it.each([
  ['opened before the cutoff', '{"pull_request":{"created_at":"2026-12-25T23:59:59Z"}}', false],
  ['opened at the cutoff', '{"pull_request":{"created_at":"2026-12-26T00:00:00Z"}}', true],
  ['unreadable', '{', false]
])('decides whether growth rules fail: %s', (_, payload, enforced) => {
  const event = path.join(directory, 'event.json')
  writeFileSync(event, payload)
  expect(isGrowthEnforced(event)).toBe(enforced)
})
