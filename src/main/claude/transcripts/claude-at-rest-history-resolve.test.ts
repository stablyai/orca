import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslTranscriptFsDistroNotRunningError } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-error'

const state = vi.hoisted((): { localRoot: string; guardedPaths: string[]; fail: Error | null } => ({
  localRoot: '',
  guardedPaths: [],
  fail: null
}))

const WSL_ROOT = '\\\\wsl.localhost\\Ubuntu'
const WSL_CLAUDE_PROJECTS = `${WSL_ROOT}\\home\\alice\\.claude\\projects`

function toLocal(path: string): string {
  const rel = path.slice(WSL_CLAUDE_PROJECTS.length).replaceAll('\\', '/').replace(/^\/+/, '')
  return join(state.localRoot, 'projects', rel)
}

vi.mock('../../native-chat/transcript-filesystem/wsl-transcript-fs-access', () => ({
  wslGatedLstat: vi.fn(async (path: string) => {
    state.guardedPaths.push(path)
    if (state.fail) {
      throw state.fail
    }
    return lstat(toLocal(path))
  })
}))

import { resolveAdmittedClaudeTranscriptPath } from './claude-at-rest-history-resolve'
import { wslGatedLstat } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'

const SESSION_ID = '5cb2acdc-b8f7-42d0-a39f-296b59100b52'
const WSL_CLAUDE_HOME = `${WSL_ROOT}\\home\\alice\\.claude`

describe('resolveAdmittedClaudeTranscriptPath on WSL UNC profile homes', () => {
  let root: string
  const signal = new AbortController().signal

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'claude-at-rest-wsl-'))
    Object.assign(state, { localRoot: root, guardedPaths: [], fail: null })
    await mkdir(join(root, 'projects'), { recursive: true })
  })

  afterEach(async () => {
    vi.mocked(wslGatedLstat).mockClear()
    await rm(root, { recursive: true, force: true })
  })

  it('finds a guest-Linux bucket transcript for a Windows-drive cwd', async () => {
    const bucket = join(root, 'projects', '-mnt-c-work-app')
    await mkdir(bucket, { recursive: true })
    await writeFile(join(bucket, `${SESSION_ID}.jsonl`), '{}\n')

    expect(
      await resolveAdmittedClaudeTranscriptPath(
        WSL_CLAUDE_HOME,
        SESSION_ID,
        'C:\\work\\app',
        signal
      )
    ).toEqual({
      kind: 'found',
      transcriptPath: `${WSL_CLAUDE_HOME}\\projects\\-mnt-c-work-app\\${SESSION_ID}.jsonl`
    })
    expect(state.guardedPaths.length).toBeGreaterThan(0)
  })

  it('translates a WSL UNC cwd into the guest-Linux project bucket', async () => {
    const bucket = join(root, 'projects', '-home-alice-repo')
    await mkdir(bucket, { recursive: true })
    await writeFile(join(bucket, `${SESSION_ID}.jsonl`), '{}\n')

    expect(
      await resolveAdmittedClaudeTranscriptPath(
        WSL_CLAUDE_HOME,
        SESSION_ID,
        `${WSL_ROOT}\\home\\alice\\repo`,
        signal
      )
    ).toEqual({
      kind: 'found',
      transcriptPath: `${WSL_CLAUDE_HOME}\\projects\\-home-alice-repo\\${SESSION_ID}.jsonl`
    })
  })

  it('reports unavailable without raw 9P reads when the distro is stopped', async () => {
    state.fail = wslTranscriptFsDistroNotRunningError('Ubuntu', 'stopped')

    expect(
      await resolveAdmittedClaudeTranscriptPath(
        WSL_CLAUDE_HOME,
        SESSION_ID,
        'C:\\work\\app',
        signal
      )
    ).toEqual({ kind: 'unavailable' })
    expect(wslGatedLstat).toHaveBeenCalled()
  })
})
