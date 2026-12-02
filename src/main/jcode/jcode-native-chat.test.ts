import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_LEGACY_IMPORT_RETAINED_BYTES } from '../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import {
  adoptionChecksFolder,
  resolveAdoptedTranscriptFolder
} from '../native-chat/agent-session-journal/history-import/adopted-transcript-source'
import { JCODE_SESSION_HISTORY } from './jcode-session-history'
import { JCODE_TRANSCRIPT_IMPORT } from './jcode-transcript-import'
import { JCODE_LAUNCH_SPEC } from './jcode-acp-launch-spec'

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jcode-chat-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('jcode chat session history', () => {
  it('reads both --resume <id> and --resume=<id>, and treats a bare flag as the picker', () => {
    expect(JCODE_SESSION_HISTORY.parseResumeArgs(['--resume', 'session_bat_1_abc'])).toEqual({
      target: 'session_bat_1_abc'
    })
    expect(JCODE_SESSION_HISTORY.parseResumeArgs(['--resume=bat'])).toEqual({ target: 'bat' })
    expect(JCODE_SESSION_HISTORY.parseResumeArgs(['--resume'])).toEqual({ target: null })
    expect(JCODE_SESSION_HISTORY.parseResumeArgs(['--continue'])).toBeNull()
  })

  it('claims an exact id or its embedded short name, not a prefix or a title', () => {
    const id = 'session_badger_1786018148756_c19f2d47d4c82395'
    const matches = JCODE_SESSION_HISTORY.resumeTargetMatches!
    expect(matches(id.toUpperCase(), id)).toBe(true)
    expect(matches('badger', id)).toBe(true)
    expect(matches('BADGER', id)).toBe(true)
    expect(matches('1786018148756', id)).toBe(false)
    expect(matches('session_badger', id)).toBe(false)
    expect(matches('unrelated', id)).toBe(false)
  })

  it('rejects non-generated ids instead of matching a substring', () => {
    const matches = JCODE_SESSION_HISTORY.resumeTargetMatches!
    expect(matches('custom-name', 'imported_cursor_f0c7b070')).toBe(false)
  })
})

describe('jcode chat transcript import', () => {
  const find = JCODE_TRANSCRIPT_IMPORT.findTranscript
  const id = 'session_bat_1795374855705_30f4775e0922cc57'

  const writeSnapshot = (sessionId: string, workingDir: unknown) =>
    writeFile(
      join(dir, `${sessionId}.json`),
      JSON.stringify({ id: sessionId, working_dir: workingDir })
    )

  it('finds the snapshot file by the native session id', async () => {
    await writeSnapshot(id, dir)
    expect(
      await find({ providerSessionId: id, store: dir, workspaceCwd: dir, launchEnv: {} })
    ).toBe(join(dir, `${id}.json`))
  })

  it('adopts a session saved in a workspace subfolder', async () => {
    const subfolder = join(dir, 'packages', 'app')
    await mkdir(subfolder, { recursive: true })
    await writeSnapshot(id, subfolder)
    const file = join(dir, `${id}.json`)
    expect(
      await find({ providerSessionId: id, store: dir, workspaceCwd: dir, launchEnv: {} })
    ).toBe(file)
    expect(adoptionChecksFolder('jcode')).toBe(true)
    expect(
      await resolveAdoptedTranscriptFolder({
        agent: 'jcode',
        filePath: file,
        source: { providerSessionId: id, workspaceCwd: dir }
      })
    ).toBe(subfolder)
  })

  it('does not adopt a session saved for another workspace, but allows an older snapshot with no cwd', async () => {
    const input = { providerSessionId: id, store: dir, workspaceCwd: dir, launchEnv: {} }
    const outside = await mkdtemp(join(tmpdir(), 'jcode-other-'))
    try {
      await writeSnapshot(id, outside)
      expect(await find(input)).toBeNull()
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
    await writeSnapshot(id, undefined)
    expect(await find(input)).toBe(join(dir, `${id}.json`))
    await writeFile(join(dir, `${id}.json`), JSON.stringify({ id }))
    expect(await find(input)).toBe(join(dir, `${id}.json`))
  })

  it('never treats a path-shaped id as a file inside the store', async () => {
    expect(
      await find({
        providerSessionId: '../../outside',
        store: dir,
        workspaceCwd: dir,
        launchEnv: {}
      })
    ).toBeNull()
  })

  it('ignores an unreadable or non-JSON snapshot', async () => {
    await writeFile(join(dir, `${id}.json`), 'not json')
    expect(
      await find({ providerSessionId: id, store: dir, workspaceCwd: dir, launchEnv: {} })
    ).toBeNull()
  })

  it('surfaces a malformed snapshot when adoption asks for strict errors', async () => {
    await writeFile(join(dir, `${id}.json`), 'not json')
    await expect(
      find({
        providerSessionId: id,
        store: dir,
        workspaceCwd: dir,
        launchEnv: {},
        strictErrors: true
      })
    ).rejects.toThrow('The saved conversation could not be read.')
  })

  it('still treats a missing snapshot as a normal miss under strict lookup', async () => {
    await expect(
      find({
        providerSessionId: id,
        store: dir,
        workspaceCwd: dir,
        launchEnv: {},
        strictErrors: true
      })
    ).resolves.toBeNull()
  })

  it('does not read an oversized snapshot just to check its workspace', async () => {
    const file = join(dir, `${id}.json`)
    await writeFile(file, 'not json')
    await truncate(file, MAX_LEGACY_IMPORT_RETAINED_BYTES + 1)
    expect(
      await find({ providerSessionId: id, store: dir, workspaceCwd: dir, launchEnv: {} })
    ).toBe(file)
  })
})

describe('jcode model-listing session cleanup', () => {
  it('removes only the listing session and its snapshots', async () => {
    const discovery = JCODE_LAUNCH_SPEC.modelDiscovery
    expect(discovery.kind).toBe('session')
    if (discovery.kind !== 'session' || !discovery.discardSession) {
      throw new Error('jcode model discovery must discard its listing session')
    }
    const id = 'session_bat_1_abc'
    const sessions = join(dir, 'sessions')
    const sessionFile = join(sessions, `${id}.json`)
    const journal = join(sessions, `${id}.journal.jsonl`)
    const temp = join(sessions, `${id}.tmp.1234.xyz`)
    const other = join(sessions, 'session_other_2_def.json')
    await mkdir(sessions)
    for (const file of [sessionFile, journal, temp, other]) {
      await writeFile(file, 'x')
    }
    await discovery.discardSession({
      sessionId: id,
      cwd: dir,
      accountHomePath: dir,
      runAgent: async () => ''
    })
    expect(await readFile(other, 'utf8')).toBe('x')
    for (const file of [sessionFile, journal, temp]) {
      await expect(readFile(file, 'utf8')).rejects.toThrow()
    }
  })
})
