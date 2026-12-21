// Mounting a launch-restored pane's view must not run push-target Git in its stopped WSL distro (E9).
import { expect, it, vi } from 'vitest'

const { trigger } = vi.hoisted(() => ({ trigger: vi.fn() }))
vi.mock(
  '../../../runtime/terminal/launch/runtime-terminal-spawn-push-target-materialization',
  () => ({
    triggerTerminalSpawnPushTargetMaterialization: trigger
  })
)

import { triggerPtySpawnPushTargetMaterialization } from './spawn-push-target-materialization'
import type { PtySpawnIpcArgs, PtySpawnIpcDeps } from './spawn-types'

it('treats an attach-only spawn as no user start', () => {
  const store = {
    getWorktreeMeta: () => ({ pushTarget: { remoteUrl: 'https://example.com/fork.git' } }),
    getRepos: () => [],
    getRepo: () => null
  }
  triggerPtySpawnPushTargetMaterialization(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the trigger reads only deps.store.
    { store } as unknown as PtySpawnIpcDeps,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the trigger reads only these fields.
    { worktreeId: 'repo::/src/app', attachOnlyView: true } as unknown as PtySpawnIpcArgs
  )

  expect(trigger.mock.calls[0]?.[6]).toEqual({ wslUserStart: false })
})
