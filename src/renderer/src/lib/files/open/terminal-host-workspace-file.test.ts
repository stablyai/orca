import { beforeEach, expect, it, vi } from 'vitest'
import { callHostRoute } from '@/runtime/rpc/calls/host-route-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import type { RuntimeTerminalPathResolution } from '#shared/terminal/runtime-terminal-file-path'
import { resolveHostWorkspaceFile } from './terminal-host-workspace-file'

vi.mock('@/runtime/rpc/calls/host-route-call', () => ({ callHostRoute: vi.fn() }))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: vi.fn()
}))

const FILE = '/home/dev/Documents/results/field-paired.json'
const PAGES_GRANTS = 'files.readTerminalArtifactChunk.v1'

// A home-folder project holds the file; the link was clicked in a worktree elsewhere under it.
function hostHolds(grant: { byteLength: number; binary?: true; absolutePath?: string }): void {
  vi.mocked(callHostRoute).mockImplementation(async (_route, _method, params) => {
    const crossWorkspace = Object.entries(params ?? {}).some(([key]) => key === 'crossWorkspace')
    const resolution: RuntimeTerminalPathResolution = {
      worktree: crossWorkspace ? 'repo-home::/home/dev' : 'repo-app::/home/dev/app',
      relativePath: crossWorkspace ? 'Documents/results/field-paired.json' : null,
      absolutePath: FILE,
      exists: true,
      isDirectory: false,
      ...(crossWorkspace
        ? {}
        : {
            openTarget: {
              kind: 'absolute-file',
              provider: 'local',
              absolutePath: FILE,
              grantId: 'grant-1',
              ...grant
            }
          })
    }
    return resolution
  })
}

function openFromWorktree(): ReturnType<typeof resolveHostWorkspaceFile> {
  return resolveHostWorkspaceFile(
    {
      target: { kind: 'environment', environmentId: 'env-m1' },
      worktreeId: 'repo-app::/home/dev/app',
      worktreePath: '/home/dev/app'
    },
    FILE,
    { hostFileOnly: true }
  )
}

beforeEach(() => {
  vi.mocked(runtimeEnvironmentSupportsCapability).mockReset().mockResolvedValue(true)
})

it('opens large text another workspace holds in the clicked workspace', async () => {
  hostHolds({ byteLength: 820_874 })
  expect(await openFromWorktree()).toMatchObject({ kind: 'grant', grantId: 'grant-1' })
})

it('opens large text in its holder on a host that cannot page granted files', async () => {
  vi.mocked(runtimeEnvironmentSupportsCapability).mockImplementation(
    async (_environmentId, capability) => capability !== PAGES_GRANTS
  )
  hostHolds({ byteLength: 820_874 })
  expect(await openFromWorktree()).toMatchObject({
    kind: 'host',
    worktreeId: 'repo-home::/home/dev'
  })
})

it('opens large text reached through a symlink in its holder, which can watch it', async () => {
  hostHolds({ byteLength: 820_874, absolutePath: '/mnt/data/field-paired.json' })
  expect(await openFromWorktree()).toMatchObject({
    kind: 'host',
    worktreeId: 'repo-home::/home/dev'
  })
})

it('opens a binary in its holder', async () => {
  hostHolds({ byteLength: 198, binary: true })
  expect(await openFromWorktree()).toMatchObject({
    kind: 'host',
    worktreeId: 'repo-home::/home/dev'
  })
})

it('opens a file too large for the host to classify in its holder', async () => {
  // A 12 MiB file with an unknown extension: the host read none of it, so it may be a binary with no flag.
  hostHolds({ byteLength: 12 * 1024 * 1024 })
  expect(await openFromWorktree()).toMatchObject({
    kind: 'host',
    worktreeId: 'repo-home::/home/dev'
  })
})

it('reports a lost host instead of switching workspaces', async () => {
  vi.mocked(runtimeEnvironmentSupportsCapability).mockImplementation(
    async (_environmentId, capability) => {
      if (capability === PAGES_GRANTS) {
        throw new Error('host unreachable')
      }
      return true
    }
  )
  hostHolds({ byteLength: 820_874 })
  await expect(openFromWorktree()).rejects.toThrow('host unreachable')
})
