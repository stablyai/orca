import { describe, expect, it } from 'vitest'
import { actionArgs } from './slack-action-args'

describe('actionArgs for slack find', () => {
  it('refuses --limit when --search is omitted', async () => {
    await expect(
      actionArgs(
        'find',
        new Map<string, string | boolean>([
          ['query', '#general'],
          ['limit', '5']
        ]),
        process.cwd()
      )
    ).rejects.toThrow('--limit requires --search.')
  })

  it('refuses blank --limit when --search is omitted', async () => {
    await expect(
      actionArgs(
        'find',
        new Map<string, string | boolean>([
          ['query', '#general'],
          ['limit', '']
        ]),
        process.cwd()
      )
    ).rejects.toThrow('--limit requires --search.')
  })

  it('keeps --limit when --search is provided', async () => {
    await expect(
      actionArgs(
        'find',
        new Map<string, string | boolean>([
          ['search', 'deploy'],
          ['limit', '5']
        ]),
        process.cwd()
      )
    ).resolves.toEqual({
      search: { text: 'deploy' },
      limit: 5
    })
  })

  it('allows lookup without --search or --limit', async () => {
    await expect(
      actionArgs(
        'find',
        new Map<string, string | boolean>([
          ['query', '#general'],
          ['workspace', 'T123']
        ]),
        process.cwd()
      )
    ).resolves.toEqual({ workspace: 'T123' })
  })
})
