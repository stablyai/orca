import { describe, expect, it } from 'vitest'
import { supportsWorkerLifecycleNodePtyOwner } from './daemon-worker-lifecycle-owner'

const node = { node: '24.22.1' }
const explicit = { ORCA_USE_RUST_PTY_HOST: '0' }

describe('bounded lifecycle PTY owner policy', () => {
  it.each([
    ['explicit Node on macOS', 'darwin', node, explicit, true],
    ['upstream default', 'darwin', node, {}, false],
    ['explicit Rust', 'darwin', node, { ORCA_USE_RUST_PTY_HOST: '1' }, false],
    ['unknown flag', 'darwin', node, { ORCA_USE_RUST_PTY_HOST: 'false' }, false],
    ['padded flag', 'darwin', node, { ORCA_USE_RUST_PTY_HOST: '0 ' }, false],
    ['no Node runtime proof', 'darwin', {}, explicit, false],
    ['empty Node runtime proof', 'darwin', { node: '' }, explicit, false],
    ['Bun reports Node compatibility', 'darwin', { ...node, bun: '1.3.7' }, explicit, false],
    [
      'Bun under Vitest',
      'darwin',
      { ...node, bun: '1.3.7' },
      { ...explicit, VITEST: 'true' },
      false
    ],
    ['unknown Bun version', 'darwin', { ...node, bun: undefined }, explicit, false],
    ['Linux Node', 'linux', node, explicit, false],
    ['Windows Node', 'win32', node, explicit, false]
  ] as const)('%s', (_name, platform, versions, env, eligible) => {
    expect(supportsWorkerLifecycleNodePtyOwner({ platform, versions, env })).toBe(eligible)
  })

  it('requires the owner flag itself, not inherited configuration or incidental backend fallback', () => {
    const inherited: Record<string, string | undefined> = {}
    Object.setPrototypeOf(inherited, explicit)
    expect(
      supportsWorkerLifecycleNodePtyOwner({ platform: 'darwin', versions: node, env: inherited })
    ).toBe(false)
    // No backend-success result can substitute for the owner's explicit selection.
    expect(
      supportsWorkerLifecycleNodePtyOwner({ platform: 'darwin', versions: node, env: {} })
    ).toBe(false)
  })
})
