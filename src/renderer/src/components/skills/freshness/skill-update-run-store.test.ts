import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  executeBundledSkillsOnTarget: vi.fn()
}))

vi.mock('@/runtime/skills/bundled/runtime-bundled-skills-client', () => ({
  executeBundledSkillsOnTarget: mocks.executeBundledSkillsOnTarget
}))

import { getSkillUpdateRun, startSkillUpdateRun } from './skill-update-run-store'

const EXECUTE_WRAPPER =
  "Error invoking remote method 'skills:bundledExecute': Error: EBUSY: resource busy or locked, rename '/home/u/.orca/skills/x'"

describe('skill update run IPC error detail', () => {
  it('shows the update failure without the Electron IPC wrapper', async () => {
    mocks.executeBundledSkillsOnTarget.mockRejectedValue(new Error(EXECUTE_WRAPPER))

    await startSkillUpdateRun({
      target: { kind: 'local' },
      names: ['orca'],
      planDigest: 'digest',
      force: []
    })

    expect(getSkillUpdateRun('local')).toMatchObject({
      state: 'error',
      message: "EBUSY: resource busy or locked, rename '/home/u/.orca/skills/x'"
    })
  })
})
