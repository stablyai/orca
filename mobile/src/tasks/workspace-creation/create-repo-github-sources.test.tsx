import { useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import {
  gitHubOriginSource,
  hasGitHubIssueSourceChoice
} from '../item-detail/mobile-tasks-reviewer-linear'
import type { GitHubRepoSources, RepoSummary } from '../mobile-tasks-provider-detail-types'
import {
  findMatchingTwinGitHubSources,
  useCreateRepoGitHubSources
} from './create-repo-github-sources'

type RecordedCall = { method: string; params: Record<string, unknown> | undefined }

const NOOP = () => {}

const ALICE_SOURCES: GitHubRepoSources = {
  issues: { owner: 'org', repo: 'project' },
  prs: { owner: 'org', repo: 'project' },
  originCandidate: { owner: 'alice', repo: 'project' },
  upstreamCandidate: { owner: 'org', repo: 'project' }
}

const PLAIN_ORG_SOURCES: GitHubRepoSources = {
  issues: { owner: 'org', repo: 'project' },
  prs: { owner: 'org', repo: 'project' },
  originCandidate: { owner: 'org', repo: 'project' },
  upstreamCandidate: null
}

const ALICE_FORK: RepoSummary = {
  id: 'repo-alice',
  displayName: 'alice-project',
  path: '/work/alice-project',
  kind: 'git',
  upstream: { owner: 'org', repo: 'project' },
  gitRemoteIdentity: {
    canonicalKey: 'github.com/org/project',
    remoteName: 'upstream',
    remoteUrl: 'https://github.com/org/project.git'
  }
}

const BOB_FORK: RepoSummary = {
  id: 'repo-bob',
  displayName: 'bob-project',
  path: '/work/bob-project',
  kind: 'git',
  upstream: { owner: 'org', repo: 'project' },
  gitRemoteIdentity: {
    canonicalKey: 'github.com/org/project',
    remoteName: 'upstream',
    remoteUrl: 'https://github.com/org/project.git'
  }
}

const SERVER_ALICE_FORK: RepoSummary = {
  id: 'repo-server-alice',
  displayName: 'alice-project',
  path: '/srv/alice-project',
  kind: 'git',
  executionHostId: 'runtime:srv-1',
  upstream: { owner: 'org', repo: 'project' },
  gitRemoteIdentity: {
    canonicalKey: 'github.com/org/project',
    remoteName: 'upstream',
    remoteUrl: 'https://github.com/org/project.git'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function makeClient(
  sent: RecordedCall[],
  handler: (
    method: string,
    params: Record<string, unknown> | undefined
  ) => Promise<RpcResponse> | RpcResponse
): RpcClient {
  return {
    sendRequest: async (method, params) => {
      const record = isRecord(params) ? params : undefined
      sent.push({ method, params: record })
      return await handler(method, record)
    },
    subscribe: () => NOOP,
    updateTerminalSubscriptionViewport: NOOP,
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 0,
    onStateChange: () => NOOP,
    notifyForeground: NOOP,
    close: NOOP
  }
}

let root: ReactTestRenderer | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
})

const tick = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function mountProbeHook(initial: {
  visible: boolean
  client: RpcClient | null
  repo: RepoSummary | null
  directSources?: GitHubRepoSources
  selectedHostedRepos: readonly RepoSummary[]
  githubRepoSources: Readonly<Record<string, GitHubRepoSources>>
}) {
  let latest: GitHubRepoSources | undefined
  let setStateExternal!: (updater: (current: typeof initial) => typeof initial) => void

  function Harness() {
    const [state, setState] = useState(initial)
    setStateExternal = setState
    latest = useCreateRepoGitHubSources({
      visible: state.visible,
      client: state.client,
      createSource: 'github',
      selectedCreateRepo: state.repo,
      selectedCreateGitHubSources: state.directSources,
      selectedHostedRepos: state.selectedHostedRepos,
      githubRepoSources: state.githubRepoSources
    })
    return null
  }

  act(() => {
    root = create(<Harness />)
  })

  return {
    current: () => latest,
    update: (patch: Partial<typeof initial>) => {
      act(() => setStateExternal((current) => ({ ...current, ...patch })))
    }
  }
}

describe('findMatchingTwinGitHubSources (STA-33048)', () => {
  it('refuses to borrow another fork checkout sources across differing origins, hosts, or missing upstream remotes', () => {
    const sources = { [ALICE_FORK.id]: ALICE_SOURCES }

    // Two forks sharing an upstream parent: bob/project must never inherit alice/project.
    expect(findMatchingTwinGitHubSources(BOB_FORK, [ALICE_FORK], sources)).toBeUndefined()
    expect(
      findMatchingTwinGitHubSources(BOB_FORK, [ALICE_FORK], sources, {
        [BOB_FORK.id]: { path: BOB_FORK.path, repository: { owner: 'bob', repo: 'project' } }
      })
    ).toBeUndefined()

    // Direct upstream clone must not inherit a sibling fork's origin choice.
    const directUpstream: RepoSummary = {
      id: 'repo-org',
      displayName: 'project',
      path: '/work/org-project',
      kind: 'git',
      gitRemoteIdentity: {
        canonicalKey: 'github.com/org/project',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/org/project.git'
      }
    }
    expect(findMatchingTwinGitHubSources(directUpstream, [ALICE_FORK], sources)).toBeUndefined()

    // GHES origin with the same owner/repo must not match github.com.
    expect(
      findMatchingTwinGitHubSources(SERVER_ALICE_FORK, [ALICE_FORK], sources, {
        [SERVER_ALICE_FORK.id]: {
          path: SERVER_ALICE_FORK.path,
          repository: { owner: 'alice', repo: 'project', host: 'ghes.example.com' }
        }
      })
    ).toBeUndefined()

    // Same fork origin without an upstream git remote must not inherit an upstream choice.
    const noUpstreamRemote: RepoSummary = {
      ...SERVER_ALICE_FORK,
      id: 'repo-server-alice-origin-only',
      gitRemoteIdentity: {
        canonicalKey: 'github.com/alice/project',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/alice/project.git'
      }
    }
    expect(findMatchingTwinGitHubSources(noUpstreamRemote, [ALICE_FORK], sources)).toBeUndefined()

    // Sibling fork without a git upstream remote must not suppress File in on a checkout that has one.
    const aliceOriginOnlySources: GitHubRepoSources = {
      issues: { owner: 'alice', repo: 'project' },
      prs: { owner: 'alice', repo: 'project' },
      originCandidate: { owner: 'alice', repo: 'project' },
      upstreamCandidate: null
    }
    expect(
      findMatchingTwinGitHubSources(
        SERVER_ALICE_FORK,
        [ALICE_FORK],
        { [ALICE_FORK.id]: aliceOriginOnlySources },
        {
          [SERVER_ALICE_FORK.id]: {
            path: SERVER_ALICE_FORK.path,
            repository: { owner: 'alice', repo: 'project' }
          }
        }
      )
    ).toBeUndefined()
  })

  it('borrows twin sources when origin (and fork upstream) match across hosts and casing', () => {
    expect(
      findMatchingTwinGitHubSources(
        SERVER_ALICE_FORK,
        [ALICE_FORK],
        { [ALICE_FORK.id]: ALICE_SOURCES },
        {
          [SERVER_ALICE_FORK.id]: {
            path: SERVER_ALICE_FORK.path,
            repository: { owner: 'Alice', repo: 'Project', host: 'github.com' }
          }
        }
      )
    ).toEqual(ALICE_SOURCES)

    const desktopOrg: RepoSummary = {
      id: 'desktop-org',
      displayName: 'project',
      path: '/desktop/org',
      kind: 'git',
      gitRemoteIdentity: {
        canonicalKey: 'github.com/org/project',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/org/project.git'
      }
    }
    const serverOrg: RepoSummary = {
      id: 'server-org',
      displayName: 'project',
      path: '/server/org',
      kind: 'git',
      executionHostId: 'runtime:srv-1',
      gitRemoteIdentity: {
        canonicalKey: 'github.com/org/project',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/org/project.git'
      }
    }
    expect(
      findMatchingTwinGitHubSources(serverOrg, [desktopOrg], { [desktopOrg.id]: PLAIN_ORG_SOURCES })
    ).toEqual(PLAIN_ORG_SOURCES)
  })
})

describe('useCreateRepoGitHubSources (STA-33048)', () => {
  it('resolves bob/project own origin and upstream, preserves zero RPCs for direct hits, and caches resolved probes across reopens', async () => {
    const sent: RecordedCall[] = []
    const client = makeClient(sent, (method, params) => {
      if (method === 'github.repoIssueSource') {
        expect(params?.repo).toBe('id:repo-bob')
        return {
          id: String(sent.length),
          ok: true,
          result:
            params?.preference === 'origin'
              ? { owner: 'bob', repo: 'project' }
              : { owner: 'org', repo: 'project' }
        }
      }
      return { id: String(sent.length), ok: true, result: null }
    })

    const hook = mountProbeHook({
      visible: true,
      client,
      repo: ALICE_FORK,
      directSources: ALICE_SOURCES,
      selectedHostedRepos: [ALICE_FORK],
      githubRepoSources: { [ALICE_FORK.id]: ALICE_SOURCES }
    })

    await tick()
    expect(sent).toHaveLength(0)
    expect(hook.current()).toEqual(ALICE_SOURCES)

    // Switch to bob/project (not read by list): starts undefined (never alice/project), then resolves bob/project + org/project.
    hook.update({ repo: BOB_FORK, directSources: undefined })
    expect(hook.current()).toBeUndefined()
    await tick()

    expect(hasGitHubIssueSourceChoice(hook.current())).toBe(true)
    expect(gitHubOriginSource(hook.current())).toEqual({ owner: 'bob', repo: 'project' })
    expect(hook.current()?.upstreamCandidate).toEqual({ owner: 'org', repo: 'project' })
    const probeCount = sent.length
    expect(probeCount).toBe(2)

    // Closing and reopening keeps the resolved probe cached for the same connection (no repeat RPCs).
    hook.update({ visible: false })
    hook.update({ visible: true })
    await tick()
    expect(sent).toHaveLength(probeCount)
    expect(gitHubOriginSource(hook.current())).toEqual({ owner: 'bob', repo: 'project' })
  })

  it('falls back to github.repoSlug on older hosts and isolates/retries across client switches and transient failures', async () => {
    const sentOld: RecordedCall[] = []
    const oldHostClient = makeClient(sentOld, (method, params) => {
      if (method === 'github.repoIssueSource') {
        return {
          id: String(sentOld.length),
          ok: false,
          error: { code: 'method_not_found', message: 'Unknown method github.repoIssueSource' }
        }
      }
      if (method === 'github.repoSlug') {
        return {
          id: String(sentOld.length),
          ok: true,
          result:
            params?.repo === 'id:repo-bob'
              ? { owner: 'bob', repo: 'project' }
              : { owner: 'alice', repo: 'project' }
        }
      }
      return { id: String(sentOld.length), ok: true, result: null }
    })

    const hook = mountProbeHook({
      visible: true,
      client: oldHostClient,
      repo: BOB_FORK,
      selectedHostedRepos: [ALICE_FORK],
      githubRepoSources: { [ALICE_FORK.id]: ALICE_SOURCES }
    })

    await tick()
    // Different fork on older host never borrows alice/project.
    expect(hasGitHubIssueSourceChoice(hook.current())).toBe(false)
    expect(gitHubOriginSource(hook.current())).toEqual({ owner: 'bob', repo: 'project' })

    // Same fork on another host on older host shares alice/project only when gitRemoteIdentity proves upstream too.
    hook.update({ repo: SERVER_ALICE_FORK })
    await tick()
    expect(hook.current()).toEqual(ALICE_SOURCES)

    // Without gitRemoteIdentity on an older host, fail closed rather than guessing an upstream remote exists.
    const unprobedServerAlice: RepoSummary = {
      ...SERVER_ALICE_FORK,
      id: 'repo-server-alice-unprobed',
      gitRemoteIdentity: undefined
    }
    hook.update({ repo: unprobedServerAlice })
    await tick()
    expect(hasGitHubIssueSourceChoice(hook.current())).toBe(false)
    expect(gitHubOriginSource(hook.current())).toEqual({ owner: 'alice', repo: 'project' })

    // Switching to a new client wipes cached results and retries after a transient failure on reopen.
    const sentNew: RecordedCall[] = []
    let fail = true
    const newHostClient = makeClient(sentNew, (method) => {
      if (method === 'github.repoIssueSource') {
        if (fail) {
          return {
            id: String(sentNew.length),
            ok: false,
            error: { code: 'internal_error', message: 'WSL distro stopped' }
          }
        }
        return {
          id: String(sentNew.length),
          ok: true,
          result: { owner: 'bob', repo: 'project' }
        }
      }
      return { id: String(sentNew.length), ok: true, result: null }
    })

    hook.update({ client: newHostClient, repo: BOB_FORK })
    expect(hook.current()).toBeUndefined()
    await tick()
    expect(hook.current()).toBeUndefined()

    fail = false
    hook.update({ visible: false })
    hook.update({ visible: true })
    await tick()
    expect(hasGitHubIssueSourceChoice(hook.current())).toBe(false)
    expect(gitHubOriginSource(hook.current())).toEqual({ owner: 'bob', repo: 'project' })
  })
})
