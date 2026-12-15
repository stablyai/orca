// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  DiscoveredSkill,
  SkillDiscoveryResult
} from '../../../../../../shared/skills/discovery/skills'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useNativeChatSkills } from './use-native-chat-skills'

const rpc = vi.hoisted(() => ({ discover: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc.discover }))

const SKILLS_ROOT = '/home/user/.agents/skills'

function makeDiscoveryResult(names: readonly string[]): SkillDiscoveryResult {
  const skills = names.map((name): DiscoveredSkill => ({
    id: name,
    name,
    description: null,
    providers: ['agent-skills'],
    sourceKind: 'home',
    sourceLabel: 'Shared',
    rootPath: SKILLS_ROOT,
    directoryPath: `${SKILLS_ROOT}/${name}`,
    skillFilePath: `${SKILLS_ROOT}/${name}/SKILL.md`,
    installed: true,
    updatedAt: null
  }))
  return {
    skills,
    sources: [
      {
        id: 'shared',
        label: 'Shared',
        path: SKILLS_ROOT,
        sourceKind: 'home',
        providers: ['agent-skills'],
        owner: null,
        exists: true
      }
    ],
    scannedAt: 0
  }
}

let tabAId: string
let tabBId: string
let pendingCleanups: (() => void)[] = []

function deferredDiscovery(): PromiseWithResolvers<SkillDiscoveryResult> {
  const deferred = Promise.withResolvers<SkillDiscoveryResult>()
  pendingCleanups.push(() => deferred.resolve(makeDiscoveryResult([])))
  return deferred
}

beforeEach(() => {
  vi.useFakeTimers()
  pendingCleanups = []
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'ws-a', folderPath: '/home/user/project-a' }),
      makeFolderWorkspace({ id: 'ws-b', folderPath: '/home/user/project-b' })
    ]
  })
  tabAId = useAppStore.getState().createUnifiedTab('folder:ws-a', 'agent-session', {
    agentSessionAgent: 'codex',
    executionHostId: 'local'
  }).id
  tabBId = useAppStore.getState().createUnifiedTab('folder:ws-b', 'agent-session', {
    agentSessionAgent: 'codex',
    executionHostId: 'local'
  }).id
  rpc.discover.mockReset()
})

afterEach(async () => {
  cleanup()
  // Drain any unresolved deferred promises so module-level inFlightDiscovery resets between tests.
  await act(async () => {
    for (const resolve of pendingCleanups) {
      resolve()
    }
    await Promise.resolve()
  })
  vi.useRealTimers()
})

// Perf contract for STA-28309 (regression introduced in #68695):
// Late skill discovery completions must not re-render a mounted composer when the picker is
// closed or switched to another context, while still seeding the cache for instant reopen.
describe('useNativeChatSkills render perf contract', () => {
  it('triggers 0 composer renders when discovery settles after the picker closes, and reopens ready', async () => {
    const firstScan = deferredDiscovery()
    const recheckScan = deferredDiscovery()
    rpc.discover
      .mockImplementationOnce(() => firstScan.promise)
      .mockImplementationOnce(() => recheckScan.promise)

    let renders = 0
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => {
        renders += 1
        return useNativeChatSkills('codex', tabAId, enabled)
      },
      { initialProps: { enabled: true } }
    )

    expect(result.current.status).toBe('loading')

    rerender({ enabled: false })
    expect(result.current.status).toBe('idle')
    const rendersAfterClose = renders

    await act(async () => {
      firstScan.resolve(makeDiscoveryResult(['late-skill']))
      await firstScan.promise
    })

    expect(renders - rendersAfterClose).toBe(0)

    // Reopening serves the late result immediately (no loading flash) while rechecking in background.
    rerender({ enabled: true })
    expect(result.current.status).toBe('ready')
    expect(result.current.skills.map((skill) => skill.name)).toEqual(['late-skill'])

    await act(async () => {
      recheckScan.resolve(makeDiscoveryResult(['late-skill', 'installed-later']))
      await recheckScan.promise
    })

    expect(result.current.status).toBe('ready')
    expect(result.current.skills.map((skill) => skill.name)).toEqual([
      'late-skill',
      'installed-later'
    ])
  })

  it('triggers 0 composer renders when a previous context settles after switching contexts', async () => {
    const scanA = deferredDiscovery()
    const scanB = deferredDiscovery()
    const recheckA = deferredDiscovery()
    rpc.discover
      .mockImplementationOnce(() => scanA.promise)
      .mockImplementationOnce(() => scanB.promise)
      .mockImplementationOnce(() => recheckA.promise)

    let renders = 0
    const { result, rerender } = renderHook(
      ({ tabId }: { tabId: string }) => {
        renders += 1
        return useNativeChatSkills('codex', tabId, true)
      },
      { initialProps: { tabId: tabAId } }
    )

    expect(result.current.status).toBe('loading')

    rerender({ tabId: tabBId })
    await act(async () => {
      scanB.resolve(makeDiscoveryResult(['skill-b']))
      await scanB.promise
    })
    expect(result.current.status).toBe('ready')
    expect(result.current.skills.map((skill) => skill.name)).toEqual(['skill-b'])
    const rendersOnB = renders

    await act(async () => {
      scanA.resolve(makeDiscoveryResult(['skill-a']))
      await scanA.promise
    })

    expect(renders - rendersOnB).toBe(0)
    expect(result.current.skills.map((skill) => skill.name)).toEqual(['skill-b'])

    // Switching back to A immediately serves the cached result without flashing loading.
    rerender({ tabId: tabAId })
    expect(result.current.status).toBe('ready')
    expect(result.current.skills.map((skill) => skill.name)).toEqual(['skill-a'])
  })
})
