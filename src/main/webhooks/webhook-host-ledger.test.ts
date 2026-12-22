import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
    expect(open('different').hooks()).toEqual([])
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
