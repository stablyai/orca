import { describe, expect, it } from 'vitest'
import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { PairedWorktreeIndex } from './paired-worktree-index'

/** A row as `worktree.ps` sends it, carrying only the fields this index reads. */
function row(worktreeId: string, worktreeInstanceId?: string): MobileRelayServerWorktreeRow {
  return {
    hostId: 'runtime:env-1',
    worktreeId,
    ...(worktreeInstanceId ? { worktreeInstanceId } : {})
  }
}

const fence = 'pairing-3\0rt-1'

describe('PairedWorktreeIndex', () => {
  it('TC-002-6 正常：按环境与 instanceId 找到服务端行的原始 worktreeId', () => {
    const index = new PairedWorktreeIndex()
    index.note('env-1', fence, [
      row('repo1::/home/dev/app', 'inst-9'),
      row('repo1::/home/dev/other', 'inst-10')
    ])
    expect(index.find('env-1', fence, 'inst-10')).toBe('repo1::/home/dev/other')
  })

  it('TC-002-7 边界：环境不同、配对栅栏不同、instanceId 缺失或无 instanceId 的行都不命中', () => {
    const index = new PairedWorktreeIndex()
    index.note('env-1', fence, [
      row('repo1::/home/dev/app', 'inst-9'),
      row('repo1::/home/dev/legacy')
    ])
    expect(index.find('env-1', fence, 'inst-9')).toBe('repo1::/home/dev/app')
    expect(index.find('env-2', fence, 'inst-9')).toBeNull()
    expect(index.find('env-1', 'pairing-4\0rt-1', 'inst-9')).toBeNull()
    expect(index.find('env-1', fence, 'inst-missing')).toBeNull()
    expect(index.find('env-1', fence, '')).toBeNull()
  })

  it('TC-002-8 边界：一个环境写满上限不影响其它环境已记录的映射，已写入的条目不被清空', () => {
    const index = new PairedWorktreeIndex()
    index.note('env-other', fence, [row('other', 'inst-other')])
    const rows = Array.from({ length: 512 + 13 }, (_, i) => row(`wt-${i}`, `inst-${i}`))

    index.note('env-1', fence, rows)

    expect(index.find('env-1', fence, 'inst-0')).toBe('wt-0')
    expect(index.find('env-other', fence, 'inst-other')).toBe('other')
  })

  it('TC-002-11 边界：单次读入超过上限时只保留前 512 条，其余不缓存', () => {
    const index = new PairedWorktreeIndex()
    const rows = Array.from({ length: 512 + 13 }, (_, i) => row(`wt-${i}`, `inst-${i}`))

    index.note('env-1', fence, rows)

    for (let i = 0; i < 512; i += 1) {
      expect(index.find('env-1', fence, `inst-${i}`)).toBe(`wt-${i}`)
    }
    // The overflow is answered from the server's rows by the caller, never guessed by the index.
    for (let i = 512; i < 512 + 13; i += 1) {
      expect(index.find('env-1', fence, `inst-${i}`)).toBeNull()
    }
  })

  it('TC-002-9 边界：本次读中消失的 instance 从同一环境的索引中移除', () => {
    const index = new PairedWorktreeIndex()
    index.note('env-1', fence, [row('gone', 'inst-9'), row('kept', 'inst-10')])
    index.note('env-2', fence, [row('other-env', 'inst-9')])

    index.note('env-1', fence, [row('kept', 'inst-10')])

    // A vanished instance must stop routing writes to a replacement checkout...
    expect(index.find('env-1', fence, 'inst-9')).toBeNull()
    expect(index.find('env-1', fence, 'inst-10')).toBe('kept')
    // ...while another environment's entry for the same instance id stays.
    expect(index.find('env-2', fence, 'inst-9')).toBe('other-env')
  })
})
