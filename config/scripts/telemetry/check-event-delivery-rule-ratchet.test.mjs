import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eventSchemas } from '../../../src/shared/telemetry/telemetry-event-registry'
import {
  checkEventDeliveryRules,
  DELIVERY_RULES_PATH,
  REGISTRY_PATH,
  resolveEventSchemaKeys,
  USAGE_DAILY_SCHEMA_PATH
} from './check-event-delivery-rule-ratchet.mjs'

let root

const write = (file, lines) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), `${lines.join('\n')}\n`)
}

const git = (...args) => execFileSync('git', args, { cwd: root })

const commitAll = (message) => {
  git('add', '.')
  git(
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    message
  )
}

describe('check-event-delivery-rule-ratchet', () => {
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'event-delivery-rule-ratchet-'))
    write(USAGE_DAILY_SCHEMA_PATH, [
      "export const DAILY_USAGE_SUMMARY_COUNTERS = ['native_chat_messages', 'workspaces_created'] as const"
    ])
    write('src/shared/telemetry/schemas/sub-schemas.ts', [
      'export const existingSubSchemas = { legacy_spread_event: {} } as const'
    ])
    write(REGISTRY_PATH, [
      "import { existingSubSchemas as aliasedSub } from './schemas/sub-schemas'",
      'export const eventSchemas = {',
      '  legacy_direct_event: {},',
      '  ...aliasedSub',
      '} as const'
    ])
    write(DELIVERY_RULES_PATH, ['export const eventDeliveryRules = {}'])
    git('init', '-q')
    commitAll('base')
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('resolves the exact same keys as runtime eventSchemas on the real repository', () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../..')
    const resolved = [
      ...resolveEventSchemaKeys((relPath) => {
        try {
          return readFileSync(path.join(repoRoot, relPath), 'utf8')
        } catch {
          return undefined
        }
      })
    ].sort()
    expect(resolved).toEqual(Object.keys(eventSchemas).sort())
  })

  it('grandfathers existing base keys without delivery rules', () => {
    expect(checkEventDeliveryRules(root, 'HEAD')).toEqual({ addedKeys: [], violations: [] })
  })

  it('rejects newly added direct and spread keys missing a delivery rule', () => {
    write('src/shared/telemetry/schemas/sub-schemas.ts', [
      'export const existingSubSchemas = {',
      '  legacy_spread_event: {},',
      '  new_spread_event: {}',
      '} as const'
    ])
    write(REGISTRY_PATH, [
      "import { existingSubSchemas as aliasedSub } from './schemas/sub-schemas'",
      'export const eventSchemas = {',
      '  legacy_direct_event: {},',
      '  new_direct_event: {},',
      '  ...aliasedSub',
      '} as const'
    ])
    const result = checkEventDeliveryRules(root, 'HEAD')
    expect(result.addedKeys).toEqual(['new_direct_event', 'new_spread_event'])
    expect(result.violations).toEqual([
      `new_direct_event: new event key is missing a delivery rule in ${DELIVERY_RULES_PATH}`,
      `new_spread_event: new event key is missing a delivery rule in ${DELIVERY_RULES_PATH}`
    ])
  })

  it('rejects invalid daily counters, non-positive or non-integer maxPerDay, extra fields, and unknown keys', () => {
    write(REGISTRY_PATH, [
      "import { existingSubSchemas as aliasedSub } from './schemas/sub-schemas'",
      'export const eventSchemas = {',
      '  legacy_direct_event: {},',
      '  ...aliasedSub,',
      '  bad_daily: {},',
      '  bad_zero: {},',
      '  bad_neg: {},',
      '  bad_float: {},',
      '  bad_extra: {}',
      '} as const'
    ])
    write(DELIVERY_RULES_PATH, [
      'export const eventDeliveryRules = {',
      "  bad_daily: { mode: 'daily', counter: 'unregistered_counter' },",
      "  bad_zero: { mode: 'single', maxPerDay: 0 },",
      "  bad_neg: { mode: 'single', maxPerDay: -3 },",
      "  bad_float: { mode: 'single', maxPerDay: 1.5 },",
      "  bad_extra: { mode: 'daily', counter: 'workspaces_created', maxPerDay: 1 },",
      "  ghost_key: { mode: 'single', maxPerDay: 1 }",
      '}'
    ])
    const { violations } = checkEventDeliveryRules(root, 'HEAD')
    expect(violations).toHaveLength(6)
    expect(violations.join('\n')).toContain('bad_daily:')
    expect(violations.join('\n')).toContain('bad_zero:')
    expect(violations.join('\n')).toContain('bad_neg:')
    expect(violations.join('\n')).toContain('bad_float:')
    expect(violations.join('\n')).toContain('bad_extra:')
    expect(violations.join('\n')).toContain('ghost_key:')
  })

  it('accepts newly added direct and spread keys with valid daily or single delivery rules', () => {
    write('src/shared/telemetry/schemas/new-sub.ts', [
      'export const newSubSchemas = { new_spread_daily: {} } as const'
    ])
    write(REGISTRY_PATH, [
      "import { existingSubSchemas as aliasedSub } from './schemas/sub-schemas'",
      "import * as newSub from './schemas/new-sub'",
      'export const eventSchemas = {',
      '  legacy_direct_event: {},',
      '  new_single_event: {},',
      '  ...aliasedSub,',
      '  ...newSub.newSubSchemas',
      '} as const'
    ])
    write(DELIVERY_RULES_PATH, [
      'const SINGLE_CAP = 5',
      'export const eventDeliveryRules = {',
      "  new_spread_daily: { mode: 'daily', counter: 'workspaces_created' },",
      "  new_single_event: { mode: 'single', maxPerDay: SINGLE_CAP }",
      '}'
    ])
    expect(checkEventDeliveryRules(root, 'HEAD')).toEqual({
      addedKeys: ['new_single_event', 'new_spread_daily'],
      violations: []
    })
  })

  it('rejects removing a delivery rule from an existing ruled key while keeping the key', () => {
    write(REGISTRY_PATH, [
      "import { existingSubSchemas as aliasedSub } from './schemas/sub-schemas'",
      'export const eventSchemas = {',
      '  legacy_direct_event: {},',
      '  ruled_event: {},',
      '  retired_event: {},',
      '  ...aliasedSub',
      '} as const'
    ])
    write(DELIVERY_RULES_PATH, [
      'export const eventDeliveryRules = {',
      "  ruled_event: { mode: 'single', maxPerDay: 5 },",
      "  retired_event: { mode: 'daily', counter: 'workspaces_created' }",
      '}'
    ])
    commitAll('add ruled events')

    write(REGISTRY_PATH, [
      "import { existingSubSchemas as aliasedSub } from './schemas/sub-schemas'",
      'export const eventSchemas = {',
      '  legacy_direct_event: {},',
      '  ruled_event: {},',
      '  ...aliasedSub',
      '} as const'
    ])
    write(DELIVERY_RULES_PATH, ['export const eventDeliveryRules = {}'])
    commitAll('drop ruled_event rule while retiring retired_event')

    expect(checkEventDeliveryRules(root, 'HEAD~1')).toEqual({
      addedKeys: [],
      violations: [
        `ruled_event: delivery rule cannot be removed from ${DELIVERY_RULES_PATH} while event key remains in ${REGISTRY_PATH}`
      ]
    })
  })
})
