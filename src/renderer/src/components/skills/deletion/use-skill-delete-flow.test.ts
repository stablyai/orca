// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { DiscoveredSkill } from '../../../../../shared/skills/discovery/skills'

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  runtimeTargetSupportsSkillDelete: vi.fn(),
  previewSkillDeletionOnRuntimeTarget: vi.fn(),
  deleteSkillsOnRuntimeTarget: vi.fn()
}))

vi.mock('@/components/dismiss/confirmation/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => mocks.confirm
}))

vi.mock('sonner', () => ({
  toast: {
    error: mocks.toastError,
    success: mocks.toastSuccess
  }
}))

vi.mock('../../../runtime/skills/configuration/runtime-skills-client', () => ({
  runtimeTargetSupportsSkillDelete: mocks.runtimeTargetSupportsSkillDelete,
  previewSkillDeletionOnRuntimeTarget: mocks.previewSkillDeletionOnRuntimeTarget,
  deleteSkillsOnRuntimeTarget: mocks.deleteSkillsOnRuntimeTarget
}))

import { useSkillDeleteFlow } from './use-skill-delete-flow'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

const SKILL: DiscoveredSkill = {
  id: 'skill-1',
  name: 'demo-skill',
  description: 'Demo skill',
  providers: ['claude'],
  sourceKind: 'home',
  sourceLabel: 'Claude',
  rootPath: '/home/u/.claude/skills',
  directoryPath: '/home/u/.claude/skills/demo-skill',
  skillFilePath: '/home/u/.claude/skills/demo-skill/SKILL.md',
  installed: true,
  updatedAt: 1700000000000
}

const PREVIEW_WRAPPER =
  "Error invoking remote method 'skills:previewDelete': Error: ENOENT: no such file or directory"

const DELETE_WRAPPER =
  "Error invoking remote method 'skills:delete': Error: EACCES: permission denied, unlink '/home/u/.agents/skills/demo-skill'"

describe('useSkillDeleteFlow IPC error detail', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('shows the preview failure toast without the Electron IPC wrapper', async () => {
    mocks.runtimeTargetSupportsSkillDelete.mockResolvedValue(true)
    mocks.previewSkillDeletionOnRuntimeTarget.mockRejectedValue(new Error(PREVIEW_WRAPPER))
    const onDeleted = vi.fn()

    const { result } = renderHook(() => useSkillDeleteFlow(LOCAL_TARGET, null, onDeleted))

    let deleted = true
    await act(async () => {
      deleted = await result.current.requestDelete([SKILL])
    })

    expect(deleted).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledWith('ENOENT: no such file or directory')
  })

  it('shows the delete failure toast without the Electron IPC wrapper', async () => {
    mocks.runtimeTargetSupportsSkillDelete.mockResolvedValue(true)
    mocks.previewSkillDeletionOnRuntimeTarget.mockResolvedValue({
      operationId: 'op-1',
      skills: [
        {
          id: 'skill-1',
          name: 'demo-skill',
          canonicalPath: '/home/u/.agents/skills/demo-skill',
          placements: [
            { kind: 'canonical', path: '/home/u/.agents/skills/demo-skill', provider: 'claude' }
          ],
          retainedSources: []
        }
      ]
    })
    mocks.confirm.mockResolvedValue(true)
    mocks.deleteSkillsOnRuntimeTarget.mockRejectedValue(new Error(DELETE_WRAPPER))
    const onDeleted = vi.fn()

    const { result } = renderHook(() => useSkillDeleteFlow(LOCAL_TARGET, null, onDeleted))

    let deleted = true
    await act(async () => {
      deleted = await result.current.requestDelete([SKILL])
    })

    expect(deleted).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledWith(
      "EACCES: permission denied, unlink '/home/u/.agents/skills/demo-skill'"
    )
  })

  it('falls back to the generic failure message for non-Error rejections', async () => {
    mocks.runtimeTargetSupportsSkillDelete.mockResolvedValue(true)
    mocks.previewSkillDeletionOnRuntimeTarget.mockRejectedValue('boom')
    const onDeleted = vi.fn()

    const { result } = renderHook(() => useSkillDeleteFlow(LOCAL_TARGET, null, onDeleted))

    let deleted = true
    await act(async () => {
      deleted = await result.current.requestDelete([SKILL])
    })

    expect(deleted).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledWith('Could not delete skills')
  })
})
