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

describe('PairedWorktreeIndex', () => {
  it('TC-002-6 正常：按环境与 instanceId 找到服务端行的原始 worktreeId', () => {
    const index = new PairedWorktreeIndex()
    index.note('env-1', [
      row('repo1::/home/dev/app', 'inst-9'),
      row('repo1::/home/dev/other', 'inst-10')
    ])
    expect(index.find('env-1', 'inst-10')).toBe('repo1::/home/dev/other')
  })

  it('TC-002-7 边界：环境不同、instanceId 缺失或无 instanceId 的行都不命中', () => {
    const index = new PairedWorktreeIndex()
    index.note('env-1', [row('repo1::/home/dev/app', 'inst-9'), row('repo1::/home/dev/legacy')])
    expect(index.find('env-1', 'inst-9')).toBe('repo1::/home/dev/app')
    expect(index.find('env-2', 'inst-9')).toBeNull()
    expect(index.find('env-1', 'inst-missing')).toBeNull()
    expect(index.find('env-1', '')).toBeNull()
  })

  it('TC-002-8 边界：超过上限后重新开始记录，旧条目不再命中', () => {
    const index = new PairedWorktreeIndex()
    for (let i = 0; i < 512; i += 1) {
      index.note('env-1', [row(`wt-${i}`, `inst-${i}`)])
    }
    index.note('env-1', [row('fresh', 'inst-fresh')])
    expect(index.find('env-1', 'inst-fresh')).toBe('fresh')
    expect(index.find('env-1', 'inst-0')).toBeNull()
  })
})
