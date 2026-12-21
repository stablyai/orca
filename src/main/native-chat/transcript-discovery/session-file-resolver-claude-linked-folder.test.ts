import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const stalled = vi.hoisted(() => {
  const releases: (() => void)[] = []
  return { releases }
})

// Links whose name starts with `offline-` sit on a network mount that never answers. Transcripts in
// a folder whose name ends in `-denied` can't be read, and in one ending in `-hung` never answer.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const folder = (path: string): string => (path.endsWith('.jsonl') ? basename(dirname(path)) : '')
  return {
    ...actual,
    lstat: vi.fn((path: string) =>
      folder(path).endsWith('-denied')
        ? Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' }))
        : folder(path).endsWith('-hung')
          ? new Promise<never>((_resolve, reject) => {
              stalled.releases.push(() => reject(Object.assign(new Error('gone'), { code: 'EIO' })))
            })
          : actual.lstat(path)
    ),
    realpath: vi.fn((path: string) =>
      basename(path).startsWith('offline-')
        ? new Promise<string>((_resolve, reject) => {
            stalled.releases.push(() => reject(Object.assign(new Error('gone'), { code: 'EIO' })))
          })
        : actual.realpath(path)
    )
  }
})

const { CLAUDE_CLI_CONVERSATIONS } = await import('../../claude/claude-cli-conversations')
const { findClaudeSessionFile } = await import('./session-file-resolver-claude-probe')

const sessionId = '8f0c7a52-3b1e-4d6a-9c2f-5e4b3a2d1c0f'
// Junctions need no admin rights on Windows.
const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir'
let root: string | null = null

afterEach(async () => {
  vi.useRealTimers()
  for (const release of stalled.releases.splice(0)) {
    release()
  }
  await new Promise((resolve) => setImmediate(resolve))
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = null
  }
})

async function projectsWithOfflineLinks(): Promise<string> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-claude-linked-resume-')))
  const projectsDir = join(root, '.claude', 'projects')
  await mkdir(projectsDir, { recursive: true })
  for (const name of ['offline-a', 'offline-b']) {
    await symlink(join(root, 'mnt', name), join(projectsDir, name), dirLinkType)
  }
  return projectsDir
}

describe('resuming a Claude session from a project folder linked into the projects folder', () => {
  it('finds and admits the transcript, but not one a deeper link points elsewhere', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-claude-linked-resume-')))
    const projectsDir = join(root, '.claude', 'projects')
    const store = join(root, 'nas', 'shared-project-sessions')
    const outside = join(root, 'outside')
    await mkdir(projectsDir, { recursive: true })
    await mkdir(store, { recursive: true })
    await mkdir(outside, { recursive: true })
    await writeFile(join(store, `${sessionId}.jsonl`), '{}\n')
    await writeFile(join(outside, 'secret.jsonl'), '{}\n')
    await symlink(store, join(projectsDir, '-Users-ada-shared-project'), dirLinkType)
    await symlink(outside, join(store, 'escape'), dirLinkType)
    const linked = join(projectsDir, '-Users-ada-shared-project')
    const transcript = join(linked, `${sessionId}.jsonl`)
    const admit = (transcriptPath: string) =>
      CLAUDE_CLI_CONVERSATIONS.transcriptImport?.admitTranscriptPath({
        store: projectsDir,
        transcriptPath
      })

    expect(await findClaudeSessionFile(projectsDir, sessionId, {})).toBe(transcript)
    expect(await admit(transcript)).toBe(transcript)
    expect(await admit(join(linked, 'escape', 'secret.jsonl'))).toBeNull()
  })

  it("finds the transcript when the cwd's own project folder is a link", async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-claude-linked-resume-')))
    const projectsDir = join(root, '.claude', 'projects')
    const store = join(root, 'nas', 'shared-project-sessions')
    await mkdir(projectsDir, { recursive: true })
    await mkdir(store, { recursive: true })
    await writeFile(join(store, `${sessionId}.jsonl`), '{}\n')
    await symlink(store, join(projectsDir, '-Users-ada-shared-project'), dirLinkType)

    // cwdBucketOnly skips the every-folder pass, so only the cwd lookup can find it.
    expect(
      await findClaudeSessionFile(projectsDir, sessionId, {
        cwd: '/Users/ada/shared-project',
        cwdBucketOnly: true
      })
    ).toBe(join(projectsDir, '-Users-ada-shared-project', `${sessionId}.jsonl`))
  })

  it("keeps looking past a linked cwd folder it can't read, even with strictErrors", async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-claude-linked-resume-')))
    const projectsDir = join(root, '.claude', 'projects')
    const store = join(root, 'nas', 'shared-project-sessions')
    const plain = join(projectsDir, 'plain-project')
    await mkdir(store, { recursive: true })
    await mkdir(plain, { recursive: true })
    await writeFile(join(plain, `${sessionId}.jsonl`), '{}\n')
    await symlink(store, join(projectsDir, '-Users-ada-shared-project-denied'), dirLinkType)

    expect(
      await findClaudeSessionFile(projectsDir, sessionId, {
        cwd: '/Users/ada/shared-project-denied',
        strictErrors: true
      })
    ).toBe(join(plain, `${sessionId}.jsonl`))
  })

  it('checks plain project folders before any linked one', async () => {
    const projectsDir = await projectsWithOfflineLinks()
    const plain = join(projectsDir, 'plain-project')
    await mkdir(plain)
    await writeFile(join(plain, `${sessionId}.jsonl`), '{}\n')

    expect(await findClaudeSessionFile(projectsDir, sessionId, {})).toBe(
      join(plain, `${sessionId}.jsonl`)
    )
    expect(stalled.releases).toHaveLength(0)
  })

  it('waits on all offline links together, once', async () => {
    const projectsDir = await projectsWithOfflineLinks()
    // Real I/O still runs; only the probe deadlines are faked.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    let settled = false
    const pending = findClaudeSessionFile(projectsDir, sessionId, {}).finally(() => {
      settled = true
    })
    while (stalled.releases.length < 2) {
      await new Promise((resolve) => setImmediate(resolve))
    }

    await vi.advanceTimersByTimeAsync(5_000)

    expect(settled).toBe(true)
    await expect(pending).resolves.toBeNull()
  })

  it('tells a strict caller that finds nothing when a linked folder did not answer', async () => {
    const projectsDir = await projectsWithOfflineLinks()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const outcome = expect(
      findClaudeSessionFile(projectsDir, sessionId, { strictErrors: true })
    ).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    while (stalled.releases.length < 2) {
      await new Promise((resolve) => setImmediate(resolve))
    }

    await vi.advanceTimersByTimeAsync(5_000)

    await outcome
  })

  it('gives up on a transcript read in a linked folder that stops answering', async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-claude-linked-resume-')))
    const projectsDir = join(root, '.claude', 'projects')
    const store = join(root, 'nas', 'shared-project-hung')
    await mkdir(projectsDir, { recursive: true })
    await mkdir(store, { recursive: true })
    await symlink(store, join(projectsDir, '-Users-ada-shared-project-hung'), dirLinkType)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    let settled = false
    const pending = findClaudeSessionFile(projectsDir, sessionId, {}).finally(() => {
      settled = true
    })
    while (stalled.releases.length < 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }

    await vi.advanceTimersByTimeAsync(5_000)

    expect(settled).toBe(true)
    await expect(pending).resolves.toBeNull()
  })
})
