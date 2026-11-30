import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CURSOR_LAUNCH_SPEC } from '../../../cursor/cursor-acp-launch-spec'
import { acpLaunchInstructions } from '../../launch/acp-instructions'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { initializeAcpStructuredSession } from './acp-structured-handshake'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import { FakeAcpChild } from '../../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../../process/testing/acp-scripted-agent.test-support'
import { AcpStructuredLane } from '../../journal/acp-structured-lane'
import type { AcpStructuredChild } from '../children/acp-structured-child'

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
  poisoned?: { has: (id: string) => boolean; clear: (id: string) => void }
) {
  const cwd = await mkdtemp(join(tmpdir(), 'orca-cursor-open-'))
  const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-cursor-data-'))
  folders.push(cwd, dataDirectory)
  const instructions = await acpLaunchInstructions(CURSOR_LAUNCH_SPEC, dataDirectory, {
    sessionId: 'chat-1',
    text: 'Standing instructions for this chat',
    env: {},
    cwd
  })
  const opens: { method: 'session/new' | 'session/load'; rules: string[] }[] = []
  let exited = false
  const connection = {
    get exited() {
      return exited
    },
    closed: false,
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
      exited = !poisoned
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
    prompts: { withdrawAll: () => {} },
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
  const opened = poisoned ? await started : null
  if (!poisoned) {
    await expect(started).rejects.toThrow('closed while starting')
  }
  return { opens, opened, rulesAfter: await readRules(cwd), dotCursor: await readdir(cwd) }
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
})

async function openAntigravityChat(
  input: { poisoned?: boolean; returnOldId?: boolean; modelOffered?: boolean } = {}
) {
  const spec = ANTIGRAVITY_LAUNCH_SPEC
  const agent = new AcpScriptedAgent()
  const cwd = tmpdir()
  const nativeId = 'earlier-session'
  const savedModel = 'gemini-4-carbon'
  const available = input.modelOffered ? savedModel : 'gemini-4-neon-high'
  const providerSessionId = input.returnOldId ? nativeId : 'replacement-session'
  const availableModels = [{ modelId: available, name: available }]
  agent.on('initialize', (frame) =>
    agent.reply(frame, {
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { resume: {} } }
    })
  )
  agent.on('session/resume', (frame) =>
    agent.reply(frame, {
      models: { currentModelId: savedModel, availableModels }
    })
  )
  agent.on('session/new', (frame) =>
    agent.reply(frame, {
      sessionId: providerSessionId,
      models: { currentModelId: available, availableModels }
    })
  )
  agent.on('session/prompt', (frame) =>
    agent.fail(frame, -32603, 'Internal error', {
      details: 'INVALID_ARGUMENT (code 400): Corrupted thought signature'
    })
  )
  const connection = new FakeAcpChild({ command: 'agy', args: [], cwd, env: {} }, {}, agent)
  const lost: Error[] = []
  const poison = new Set(input.poisoned ? [nativeId] : [])
  const child = { ended: false, closeRequested: false, journalClosed: null, connection, spec }
  const options = new AcpStructuredOptions()
  let lane: AcpStructuredLane | undefined
  const clear = () => {
    lane?.dispose()
    lane = undefined
  }
  const start = {
    acquire: { identity: { sessionId: 'chat-1' }, fence: 2, permissionMode: 'own' },
    signal: new AbortController().signal,
    deps: { now: () => 42 },
    launch: {
      spec,
      cwd,
      env: {},
      resume: {
        sessionId: nativeId,
        key: 'earlier-key',
        cursor: '{"v":1,"auth":"agy-login","model":"gemini-4-carbon"}',
        mayBeUnsaved: async () => false,
        lossKeys: []
      }
    },
    connection,
    options,
    prompts: { withdrawAll: () => {} },
    child,
    abandoned: () => false,
    lanes: {
      create: (id: string) =>
        (lane = new AcpStructuredLane({
          sessionId: 'chat-1',
          providerSessionId: id,
          agent: spec.agent,
          agentName: 'Antigravity',
          generation: 'generation-2',
          dialect: spec.dialect,
          sink: { tryAppendTransition: () => ({ accepted: true }) },
          logger: { warn: () => {}, error: () => {} },
          onFailed: () => {},
          onInputAccepted: () => {}
        })),
      clear,
      finishLoad: () => null
    },
    onSettled: () => {},
    onSessionLost: (error: Error) => lost.push(error),
    poisoned: { has: (id: string) => poison.has(id), clear: (id: string) => poison.delete(id) }
  }
  try {
    const opened = await initializeAcpStructuredSession(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the unused launch and child fields are outside this in-memory handshake.
      start as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the successful handshake installs the turn handler on its child.
    const turns = (child as unknown as AcpStructuredChild).turns!
    turns.dispatch(
      { clientMessageId: 'send-1', requestedAt: 42, prompt: [{ type: 'text', text: 'Continue' }] },
      'cancel'
    )
    await turns.whenIdle()
    return { link: opened.link, frames: agent.frames, lost, acceptsRequests: turns.acceptsRequests }
  } finally {
    clear()
    agent.close()
  }
}

describe('an Antigravity chat open', () => {
  it('abandons a resume whose catalog lost the recorded model and binds the next prompt to one replacement', async () => {
    const { link, frames } = await openAntigravityChat()
    expect(frames.map(({ method }) => method)).toEqual([
      'initialize',
      'session/resume',
      'session/new',
      'session/prompt'
    ])
    expect(frames.at(-1)?.params).toMatchObject({ sessionId: 'replacement-session' })
    expect(link).toMatchObject({
      handle: {
        nativeId: 'replacement-session',
        resumeCursor: '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high"}'
      },
      replaces: { key: 'earlier-key', reason: 'backend-changed' }
    })
  })

  it('retires a resumed corrupted conversation without retiring its fresh replacement on the same failure', async () => {
    const resumed = await openAntigravityChat({ modelOffered: true })
    expect(resumed.lost).toHaveLength(1)
    expect(ANTIGRAVITY_LAUNCH_SPEC.dialect.replacesPoisonedSession?.(resumed.lost[0]!)).toBe(true)
    const replaced = await openAntigravityChat({ poisoned: true })
    expect(replaced.link?.replaces?.reason).toBe('poisoned')
    expect(replaced.lost).toEqual([])
    expect(replaced.acceptsRequests).toBe(true)
    expect(replaced.frames.map(({ method }) => method)).toEqual([
      'initialize',
      'session/new',
      'session/prompt'
    ])
  })

  it('rejects a replacement that reuses the old native ID', async () => {
    await expect(openAntigravityChat({ returnOldId: true })).rejects.toThrow(
      'ACP agent reused the previous session ID'
    )
  })
})
