import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { WebhookHostLedger } from './webhook-host-ledger'

it('preserves a Blue webhook without exposing it in either file a downgraded host reconciles', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-hook-rollback-'))
  const files = new Map<string, 'newer' | 'daybreak'>([['other', 'newer']])
  const open = (account = 'owner') =>
    new WebhookHostLedger(
      root,
      () => account,
      () => files
    )
  const botsIn = (file: string) => {
    const data: { hooks: { botId: string }[] } = JSON.parse(readFileSync(join(root, file), 'utf8'))
    return data.hooks.map((hook) => hook.botId)
  }
  const hook = {
    hookId: 'wh_1111111111111111',
    botId: 'bot',
    automationId: 'rule',
    epoch: 5,
    state: 'paused'
  } as const
  try {
    const host = open()
    host.saveHook(hook)
    host.saveHook({ ...hook, botId: 'other', hookId: 'wh_2222222222222222' })
    files.set('bot', 'daybreak')
    host.refile()
    expect(botsIn('webhook-host.json')).toEqual([])
    expect(botsIn('webhook-host-newer-agents.json')).toEqual(['other'])
    const primary = join(root, 'webhook-host.json')
    const before = readFileSync(primary, 'utf8')
    const otherAccount = open('different')
    expect(otherAccount.hooks()).toEqual([])
    otherAccount.refile()
    expect(readFileSync(primary, 'utf8')).toBe(before)
    const restored = open()
    expect(restored.hook(hook.hookId)).toEqual(hook)
    files.delete('bot')
    restored.refile()
    expect(botsIn('webhook-host.json')).toEqual(['bot'])
    expect(botsIn('webhook-host-daybreak.json')).toEqual([])
    expect(open().hooks()).toHaveLength(2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.each(['{', '{"account":"owner","hooks":[{}]}'])(
  'keeps an unreadable Blue file intact and recovers its other registrations (%s)',
  (unreadable) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-hook-recovery-'))
    const file = join(root, 'webhook-host-daybreak.json')
    const groups = new Map<string, 'daybreak'>()
    const open = () =>
      new WebhookHostLedger(
        root,
        () => 'owner',
        () => groups
      )
    const hook = {
      hookId: 'wh_1111111111111111',
      botId: 'one',
      automationId: 'rule',
      epoch: 5,
      state: 'live'
    } as const
    const other = { ...hook, botId: 'two', hookId: 'wh_2222222222222222' }
    try {
      open().saveHook(hook)
      groups.set('one', 'daybreak')
      groups.set('two', 'daybreak')
      writeFileSync(file, unreadable)
      const host = open()
      host.refile()
      expect(readFileSync(file, 'utf8')).toBe(unreadable)
      expect(open().hooks()).toEqual([hook])
      writeFileSync(file, JSON.stringify({ account: 'owner', hooks: [other] }))
      host.refile()
      const restored = open()
      expect(restored.hook(hook.hookId)).toEqual(hook)
      expect(restored.hook(other.hookId)).toEqual(other)
      expect(JSON.parse(readFileSync(join(root, 'webhook-host.json'), 'utf8')).hooks).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
)
