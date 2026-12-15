import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CURSOR_LAUNCH_SPEC } from '../../../cursor/cursor-acp-launch-spec'
import { acpLaunchInstructions } from '../../launch/acp-instructions'
import { acpInstructionsWithVisuals } from '../../launch/acp-visuals-instructions'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { initializeAcpStructuredSession } from './acp-structured-handshake'

const folders: string[] = []
afterEach(async () => {
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function readRules(cwd: string): Promise<string[]> {
  const dir = join(cwd, '.cursor', 'rules')
  const names = await readdir(dir).catch(() => [])
  return Promise.all(names.map((name) => readFile(join(dir, name), 'utf8')))
}

/** Opens a Cursor chat against a stub agent that, like cursor-agent, reads the folder's rules when a
 *  session opens; the stub then exits, ending the start right after the open. */
async function openCursorChat(
  resumeSessionId: string | null,
  poisoned?: { has: (id: string) => boolean; clear: (id: string) => void },
  options?: {
    text?: string | null
    visuals?: boolean
    blockDotCursor?: boolean
    missingCwd?: boolean
    kept?: boolean
    complete?: boolean
  }
) {
  const root = await mkdtemp(join(tmpdir(), 'orca-cursor-open-'))
  const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-cursor-data-'))
  folders.push(root, dataDirectory)
  const cwd = options?.missingCwd ? join(root, 'deleted-worktree') : root
  if (options?.blockDotCursor) {
    await writeFile(join(cwd, '.cursor'), 'not-a-directory')
  }
  const text =
    options && 'text' in options ? (options.text ?? null) : 'Standing instructions for this chat'
  const instructions = options?.visuals
    ? (
        await acpInstructionsWithVisuals(
          CURSOR_LAUNCH_SPEC,
          { dataDirectory },
          { sessionId: 'chat-1', text, env: {}, cwd },
          {
            folder: join(dataDirectory, 'chat-scratch', 'chat-1'),
            skill: {
              pluginDir: join(dataDirectory, 'skills'),
              skillsRoot: join(dataDirectory, 'skills')
            }
          }
        )
      ).launch
    : await acpLaunchInstructions(CURSOR_LAUNCH_SPEC, dataDirectory, {
        sessionId: 'chat-1',
        text,
        env: {},
        cwd
      })
  const opens: { method: 'session/new' | 'session/load'; rules: string[] }[] = []
  let exited = false
  const complete = Boolean(poisoned || options?.complete)
  const connection = {
    get exited() {
      return exited
    },
    closed: false,
    ...(options?.kept ? { kept: {} } : {}),
    stderrTail: () => '',
    initialize: async () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } }),
    start: async (params: { sessionId?: string }, accept: (started: unknown) => void) => {
      opens.push({
        method: params.sessionId ? 'session/load' : 'session/new',
        rules: await readRules(cwd)
      })
      const started = {
        kind: params.sessionId ? 'loaded' : 'new',
        sessionId: 'cursor-session',
        response: {}
      }
      accept(started)
      exited = !complete
      return started
    }
  }
  const launch = {
    spec: CURSOR_LAUNCH_SPEC,
    cwd,
    env: {},
    ...instructions,
    resume: resumeSessionId
      ? { sessionId: resumeSessionId, key: 'k', mayBeUnsaved: async () => false, lossKeys: [] }
      : undefined
  }
  const lane = {
    dispose: () => {},
    apply: () => {},
    translator: { finishLoad: () => {}, contextModels: () => [] }
  }
  const input = {
    acquire: { identity: { sessionId: 'chat-1' }, fence: 1 },
    signal: new AbortController().signal,
    deps: { now: () => 42 },
    launch,
    connection,
    options: new AcpStructuredOptions(),
    prompts: { withdrawAll: () => {}, withdrawPrompt: () => {} },
    child: {
      ended: false,
      closeRequested: false,
      journalClosed: null,
      connection,
      spec: launch.spec
    },
    abandoned: () => false,
    lanes: { create: () => lane, clear: () => {}, finishLoad: () => null },
    onSettled: () => {},
    onSessionLost: () => {},
    poisoned
  }
  const started = initializeAcpStructuredSession(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start ends right after the open, so only the members above are read.
    input as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
  )
  const opened = complete ? await started : null
  if (!complete) {
    await expect(started).rejects.toThrow('closed while starting')
  }
  return {
    cwd,
    opens,
    opened,
    rulesAfter: await readRules(cwd),
    dotCursor: await readdir(cwd).catch(() => [])
  }
}

describe('a Cursor chat open', () => {
  it('places the standing instructions rule for a reopen and removes it afterwards', async () => {
    const { opens, rulesAfter, dotCursor } = await openCursorChat('cursor-session')
    expect(opens).toHaveLength(1)
    expect(opens[0].method).toBe('session/load')
    expect(opens[0].rules).toHaveLength(1)
    expect(opens[0].rules[0]).toContain('alwaysApply: true')
    expect(opens[0].rules[0]).toContain('Standing instructions for this chat')
    expect(rulesAfter).toEqual([])
    expect(dotCursor).toEqual([])
  })

  it('places it for a new session the same way', async () => {
    const { opens, rulesAfter, dotCursor } = await openCursorChat(null)
    expect(opens.map((open) => [open.method, open.rules.length])).toEqual([['session/new', 1]])
    expect(rulesAfter).toEqual([])
    expect(dotCursor).toEqual([])
  })

  it('replaces a poisoned saved session with session/new and clears its poisoned mark', async () => {
    const ids = new Set(['poisoned-sid'])
    const { opens, opened } = await openCursorChat('poisoned-sid', {
      has: (id) => ids.has(id),
      clear: (id) => void ids.delete(id)
    })
    expect(opens.map((open) => open.method)).toEqual(['session/new'])
    expect(ids.has('poisoned-sid')).toBe(false)
    expect(opened?.link).toMatchObject({
      origin: 'created',
      replaces: { key: 'k', reason: 'restore-failed', replacedAt: 42 }
    })
  })

  it('places inline visuals transiently on open and cleans up afterwards', async () => {
    const writable = await openCursorChat(null, undefined, { text: null, visuals: true })
    expect(writable.opens).toHaveLength(1)
    expect(writable.opens[0].rules).toHaveLength(1)
    expect(writable.opens[0].rules[0]).toContain('## Inline visuals')
    expect(writable.rulesAfter).toEqual([])
    expect(writable.dotCursor).toEqual([])
  })

  it('reopens without visuals when .cursor/rules is unwritable instead of replacing the session', async () => {
    const unwritableReopen = await openCursorChat('cursor-session', undefined, {
      text: null,
      visuals: true,
      blockDotCursor: true,
      complete: true
    })
    expect(unwritableReopen.opens).toEqual([{ method: 'session/load', rules: [] }])
    expect(unwritableReopen.opened?.link).toBeDefined()
    expect(unwritableReopen.opened?.link?.replaces).toBeUndefined()
  })

  it('still fails closed when required standing instructions cannot be placed', async () => {
    const requiredError = await openCursorChat(null, undefined, {
      text: 'Required standing instructions',
      visuals: true,
      blockDotCursor: true,
      complete: true
    }).catch((error: unknown) => error)
    expect(requiredError).toMatchObject({ code: expect.stringMatching(/^(EEXIST|ENOTDIR)$/) })
  })

  it('skips placing the opening rule when reattaching to a kept relay', async () => {
    const kept = await openCursorChat('cursor-session', undefined, {
      text: null,
      visuals: true,
      missingCwd: true,
      kept: true,
      complete: true
    })
    expect(kept.opens).toEqual([{ method: 'session/load', rules: [] }])
    await expect(stat(kept.cwd)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
