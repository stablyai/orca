import { describe, expect, it } from 'vitest'
import { coreChatActionArgs } from './chat-app-args'

describe('coreChatActionArgs read', () => {
  it('refuses --download combined with --limit and --before', async () => {
    await expect(
      coreChatActionArgs(
        'read',
        new Map<string, string | boolean>([
          ['download', 'F123'],
          ['limit', '10'],
          ['before', '1700000000.000100']
        ]),
        process.cwd()
      )
    ).rejects.toThrow('--download saves a file and cannot be combined with --limit, --before.')
  })

  it('refuses --download combined with --limit or --before individually', async () => {
    await expect(
      coreChatActionArgs(
        'read',
        new Map<string, string | boolean>([
          ['download', 'F123'],
          ['limit', '5']
        ]),
        process.cwd()
      )
    ).rejects.toThrow('--download saves a file and cannot be combined with --limit.')

    await expect(
      coreChatActionArgs(
        'read',
        new Map<string, string | boolean>([
          ['download', 'F123'],
          ['before', '1700000000.000100']
        ]),
        process.cwd()
      )
    ).rejects.toThrow('--download saves a file and cannot be combined with --before.')
  })

  it('allows --download without paging flags', async () => {
    const args = await coreChatActionArgs(
      'read',
      new Map<string, string | boolean>([
        ['download', 'F123'],
        ['out', 'report.pdf']
      ]),
      process.cwd()
    )
    expect(args).toEqual({ download: 'F123', stream: true })
  })

  it('allows --limit and --before without --download', async () => {
    const args = await coreChatActionArgs(
      'read',
      new Map<string, string | boolean>([
        ['limit', '10'],
        ['before', '1700000000.000100']
      ]),
      process.cwd()
    )
    expect(args).toEqual({ limit: 10, before: '1700000000.000100' })
  })
})
