import { describe, expect, it } from 'vitest'
import { mapRuntimeError } from './rpc-response'
import { BRANCH_SWITCH_REFUSED_CODE } from '../../../../shared/git/branch-switch-target'
import { BranchSwitchRefusedError } from '../../../git/worktrees/checkout/branch-switch'
import { BranchSwitchCollisionError } from '../../../git/worktrees/checkout/branch-switch-target'

// 分支切换/创建的用户可见拒绝必须在 RPC 答复里与其它运行时失败区分开：
// 插件宿主中继靠这个专用 code 决定是否保留服务端原文。

describe('mapRuntimeError branch refusals', () => {
  it('把拒绝的切换映射为专用 code，并保留给用户读的原文', () => {
    const refusal = new BranchSwitchRefusedError(
      'Commit or stash the changes before switching branches.'
    )

    expect(mapRuntimeError('req-1', { runtimeId: 'rt-1' }, refusal).error).toEqual({
      code: BRANCH_SWITCH_REFUSED_CODE,
      message: refusal.message
    })
  })

  it('把分支重名映射为同一专用 code，并保留 existingBranch 数据', () => {
    const collision = new BranchSwitchCollisionError('feature/x')

    expect(mapRuntimeError('req-1', { runtimeId: 'rt-1' }, collision).error).toEqual({
      code: BRANCH_SWITCH_REFUSED_CODE,
      message: collision.message,
      data: { existingBranch: 'feature/x' }
    })
  })
})
