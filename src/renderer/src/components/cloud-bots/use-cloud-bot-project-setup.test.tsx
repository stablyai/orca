// @vitest-environment happy-dom
// New bot → "Set up" for a repo with no Cloud project: the desktop Project for the repo is the one
// turned on, the form keeps every field while it re-reads its options, and the new project is picked.

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RepoOption } from './cloud-bot-repo-options'

const options: { repos: RepoOption[]; fail: boolean } = vi.hoisted(() => ({
  repos: [],
  fail: false
}))
vi.mock('./cloud-bots-call', () => ({
  cloudBotsCall: vi.fn(async () =>
    options.fail
      ? { ok: false, error: { code: 'unreachable', status: null } }
      : { ok: true, value: { repos: options.repos } }
  )
}))
vi.mock('./cloud-bot-agent-login', () => ({ useCloudBotClaudeLoginLink: () => 'linked' }))
vi.mock('@/store', () => ({
  useAppStore: <T,>(selector: (state: unknown) => T): T => selector({ projects: [], repos: [] })
}))

import { cloudProjectNameForRepo, desktopProjectForRepo } from './use-cloud-bot-project-setup'
import { useCloudBotNewBotForm } from './use-cloud-bot-new-bot-form'
import { cloudBotsCall } from './cloud-bots-call'

const WEB: RepoOption = {
  githubRepoId: 7,
  fullName: 'acme/web',
  installationId: 1,
  defaultBranch: 'main',
  environments: []
}
const API: RepoOption = { ...WEB, githubRepoId: 8, fullName: 'acme/api' }
const BUILT_ENV = {
  environmentId: 'env_new',
  name: 'web',
  activeBuildId: null,
  machineSize: 'standard' as const,
  hasSecrets: false
}

function project(id: string, remotes: string[], cloudProjectId?: string): Project {
  const value = {
    id,
    displayName: id,
    sourceRepoIds: [],
    members: remotes.map((remoteUrl) => ({ kind: 'git', gitRemoteIdentity: { remoteUrl } })),
    ...(cloudProjectId ? { cloudTarget: { kind: 'orca-cloud', projectId: cloudProjectId } } : {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test Project carries only the fields the matcher reads.
  return value as unknown as Project
}

const NO_REPOS: Pick<Repo, 'id' | 'gitRemoteIdentity'>[] = []

describe('which desktop Project "Set up" turns on', () => {
  it('picks the Project whose only repository is the picked one', () => {
    const projects = [
      project('multi', ['https://github.com/acme/web', 'https://github.com/acme/api']),
      project('web', ['git@github.com:Acme/Web.git'])
    ]
    expect(desktopProjectForRepo('acme/web', projects, NO_REPOS)?.id).toBe('web')
  })

  it('skips a Project already on Orca Cloud, and has none for another repository', () => {
    const projects = [project('web', ['https://github.com/acme/web'], 'env_old')]
    expect(desktopProjectForRepo('acme/web', projects, NO_REPOS)).toBeNull()
    expect(
      desktopProjectForRepo('acme/api', [project('web', ['https://github.com/acme/web'])], NO_REPOS)
    ).toBeNull()
  })

  it('names a Cloud project made for the repository alone after it', () => {
    expect(cloudProjectNameForRepo('acme/web')).toBe('web')
  })
})

describe('New bot form refresh after a setup', () => {
  afterEach(() => {
    cleanup()
    options.fail = false
  })

  it('keeps the draft on screen and picks the new project for the same repo', async () => {
    options.repos = [WEB, API]
    const { result } = renderHook(() => useCloudBotNewBotForm(true))
    await waitFor(() => expect(result.current.load.state).toBe('ready'))
    act(() => {
      result.current.pickRepo(WEB)
      result.current.setValues({ baseBranch: 'release', consented: true })
    })
    options.repos = [{ ...WEB, environments: [BUILT_ENV] }, API]
    act(() => result.current.refresh('env_new'))
    // Never back to loading: a setup dialog sits over the form while this runs.
    expect(result.current.load.state).toBe('ready')
    await waitFor(() => expect(result.current.values.environmentId).toBe('env_new'))
    expect(result.current.values).toMatchObject({
      repoId: WEB.githubRepoId,
      baseBranch: 'release',
      consented: true
    })
    expect(result.current.ready).toBe(true)
  })

  it('leaves the form as it was when the re-read fails', async () => {
    options.repos = [WEB]
    const { result } = renderHook(() => useCloudBotNewBotForm(true))
    await waitFor(() => expect(result.current.values.repoId).toBe(WEB.githubRepoId))
    act(() => result.current.setValues({ baseBranch: 'release' }))
    options.fail = true
    const reads = vi.mocked(cloudBotsCall).mock.calls.length
    act(() => result.current.refresh('env_new'))
    await waitFor(() => expect(vi.mocked(cloudBotsCall).mock.calls.length).toBe(reads + 1))
    // Let the failed answer land before checking nothing moved.
    await act(async () => {})
    expect(result.current.load.state).toBe('ready')
    expect(result.current.values).toMatchObject({ baseBranch: 'release', environmentId: null })
  })
})
