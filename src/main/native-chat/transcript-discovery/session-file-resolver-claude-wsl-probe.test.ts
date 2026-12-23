import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  WslTranscriptFsError,
  wslTranscriptFsDistroNotRunningError
} from '../transcript-filesystem/wsl-transcript-fs-error'
import {
  TEST_WSL_UNC_CLAUDE_CWD,
  TEST_WSL_UNC_CLAUDE_HOME,
  TEST_WSL_UNC_CLAUDE_PROJECTS_ROOT,
  createWslUncProjectsFsFixture,
  type WslUncProjectsFsFixture
} from './session-file-resolver-claude-wsl-probe.test-fixture'

const SESSION_ID = '5cb2acdc-b8f7-42d0-a39f-296b59100b52'

const fixture: WslUncProjectsFsFixture = vi.hoisted(() => ({
  localProjectsRoot: '',
  failLstat: null
}))

vi.mock('../transcript-filesystem/wsl-transcript-fs-access', async () => {
  const { createWslUncProjectsFsMock } =
    await import('./session-file-resolver-claude-wsl-probe.test-fixture')
  return {
    ...createWslUncProjectsFsMock(fixture),
    wslGatedStat: vi.fn(),
    wslGatedAccess: vi.fn()
  }
})

import { resolveSessionFilePath } from '../session-file-resolver'
import { claudeLaunchResumesTranscript } from '../../claude/structured/launch/claude-structured-launch-home'

describe('Claude WSL UNC cwd-bucket transcript probe', () => {
  let root: string
  let projectsRoot: string

  beforeEach(async () => {
    Object.assign(fixture, createWslUncProjectsFsFixture())
    root = await mkdtemp(join(tmpdir(), 'claude-wsl-unc-probe-'))
    projectsRoot = join(root, 'projects')
    await mkdir(projectsRoot, { recursive: true })
    fixture.localProjectsRoot = projectsRoot
  })

  afterEach(async () => {
    fixture.failLstat = null
    await rm(root, { recursive: true, force: true })
  })

  it('recovers pre-handle transcripts across UNC, WSL-Linux, and Windows-drive cwds while honoring cwdBucketOnly', async () => {
    await mkdir(join(projectsRoot, '-home-alice-other'), { recursive: true })
    await writeFile(join(projectsRoot, '-home-alice-other', `${SESSION_ID}.jsonl`), '{}\n')

    // cwdBucketOnly must not match a transcript in an unrelated project bucket.
    expect(
      await claudeLaunchResumesTranscript({
        router: undefined,
        leafUuid: null,
        providerSessionId: SESSION_ID,
        claudeConfigDir: TEST_WSL_UNC_CLAUDE_HOME,
        recordHome: TEST_WSL_UNC_CLAUDE_HOME,
        cwd: TEST_WSL_UNC_CLAUDE_CWD,
        cwdBucketOnly: true
      })
    ).toBe(false)

    // Without cwdBucketOnly, fallback scan still discovers the transcript in the other bucket.
    expect(
      await resolveSessionFilePath('claude', SESSION_ID, {
        claudeProjectsDir: TEST_WSL_UNC_CLAUDE_PROJECTS_ROOT,
        cwd: TEST_WSL_UNC_CLAUDE_CWD
      })
    ).toBe(join(TEST_WSL_UNC_CLAUDE_PROJECTS_ROOT, '-home-alice-other', `${SESSION_ID}.jsonl`))

    // Placing the transcript in the WSL-Linux bucket of UNC_CWD recovers it on a fresh launch.
    await mkdir(join(projectsRoot, '-home-alice-repo'), { recursive: true })
    await writeFile(join(projectsRoot, '-home-alice-repo', `${SESSION_ID}.jsonl`), '{}\n')
    expect(
      await resolveSessionFilePath('claude', SESSION_ID, {
        claudeProjectsDir: TEST_WSL_UNC_CLAUDE_PROJECTS_ROOT,
        cwd: TEST_WSL_UNC_CLAUDE_CWD,
        cwdBucketOnly: true
      })
    ).toBe(`${TEST_WSL_UNC_CLAUDE_PROJECTS_ROOT}\\-home-alice-repo\\${SESSION_ID}.jsonl`)

    expect(
      await claudeLaunchResumesTranscript({
        router: undefined,
        leafUuid: null,
        providerSessionId: SESSION_ID,
        claudeConfigDir: '//wsl.localhost/Ubuntu/home/alice/.claude',
        recordHome: '//wsl.localhost/Ubuntu/home/alice/.claude',
        cwd: TEST_WSL_UNC_CLAUDE_CWD,
        cwdBucketOnly: true
      })
    ).toBe(true)

    // A Windows drive cwd also resolves a transcript stored under its WSL /mnt/<drive> bucket.
    await mkdir(join(projectsRoot, '-mnt-c-work-app'), { recursive: true })
    await writeFile(join(projectsRoot, '-mnt-c-work-app', `${SESSION_ID}.jsonl`), '{}\n')
    expect(
      await resolveSessionFilePath('claude', SESSION_ID, {
        claudeProjectsDir: TEST_WSL_UNC_CLAUDE_PROJECTS_ROOT,
        cwd: 'C:\\work\\app',
        cwdBucketOnly: true
      })
    ).toBe(`${TEST_WSL_UNC_CLAUDE_PROJECTS_ROOT}\\-mnt-c-work-app\\${SESSION_ID}.jsonl`)
  })

  it('rejects symlinked buckets and propagates WSL filesystem refusals instead of reporting a miss', async () => {
    const outside = join(root, 'outside')
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, `${SESSION_ID}.jsonl`), '{}\n')
    await symlink(outside, join(projectsRoot, '-home-alice-repo'), 'junction')

    expect(
      await resolveSessionFilePath('claude', SESSION_ID, {
        claudeProjectsDir: TEST_WSL_UNC_CLAUDE_PROJECTS_ROOT,
        cwd: TEST_WSL_UNC_CLAUDE_CWD,
        cwdBucketOnly: true
      })
    ).toBeNull()

    fixture.failLstat = () => wslTranscriptFsDistroNotRunningError('Ubuntu', 'stopped')
    const failure = await resolveSessionFilePath('claude', SESSION_ID, {
      claudeProjectsDir: TEST_WSL_UNC_CLAUDE_PROJECTS_ROOT,
      cwd: TEST_WSL_UNC_CLAUDE_CWD,
      cwdBucketOnly: true
    }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(WslTranscriptFsError)
    expect(failure).toMatchObject({ code: 'unavailable' })
  })
})
