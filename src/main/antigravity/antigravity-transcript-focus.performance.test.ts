// #70635: focus used to read journal boundaries and unchanged transcripts before checking for advance.
import { randomUUID } from 'node:crypto'
import type * as Fs from 'node:fs'
import type * as Promises from 'node:fs/promises'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import type * as OpenDirectory from '../../shared/open-directory'
import { ReaderSlot } from '../native-chat/agent-session-journal/journal-sql-reader-slot'
import { scheduleOpenStructuredAgentSessionAtRestHistory } from '../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-refresh'
import { StructuredAgentSessionTaskQueue } from '../native-chat/agent-session-wire/host/structured-agent-session-task-queue'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { antigravitySessionSlotDir } from './antigravity-session-store'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCompletedNativeTurn,
  setupAntigravityReconcileHarness,
  TEST_NOW,
  TEST_PROVIDER_SESSION_ID as provider
} from './antigravity-transcript-reconcile.test-fixture'

const { calls, count, stall, freezeDir, dirStats, virtualDir, wrapDirectoryHandle } = vi.hoisted(
  () => {
    const calls: string[] = []
    const stall = { stat: false }
    const freezeDir = { active: false }
    const dirStats = { entriesEnumerated: 0, handleReads: 0, openDirs: 0, openFsDirs: 0 }
    const virtualDir = { path: '', count: 0 }
    const virtualDirent = (index: number): Fs.Dirent =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Dirent shape used by listChunkNames.
      ({
        name: `${String(index).padStart(5, '0')}.jsonl`,
        isFile: () => true,
        isDirectory: () => false,
        isBlockDevice: () => false,
        isCharacterDevice: () => false,
        isFIFO: () => false,
        isSocket: () => false,
        isSymbolicLink: () => false,
        parentPath: virtualDir.path,
        path: virtualDir.path
      }) as Fs.Dirent
    const createVirtualDirHandle = (
      dirPath: string,
      total: number
    ): OpenDirectory.DirectoryHandle => {
      let next = 0
      let closed = false
      const readSync = () => (closed || next >= total ? null : virtualDirent(++next))
      const read = async () => readSync()
      const closeSync = () => {
        closed = true
      }
      const close = async () => {
        closeSync()
      }
      return {
        path: dirPath,
        read,
        readSync,
        close,
        closeSync,
        async *[Symbol.asyncIterator]() {
          try {
            for (let entry = await read(); entry; entry = await read()) {
              yield entry
            }
          } finally {
            await close()
          }
        }
      }
    }
    const wrapDirectoryHandle = (
      handle: OpenDirectory.DirectoryHandle,
      layer: 'fs' | 'handle'
    ): OpenDirectory.DirectoryHandle => {
      const openKey = layer === 'fs' ? 'openFsDirs' : 'openDirs'
      const readKey = layer === 'fs' ? 'entriesEnumerated' : 'handleReads'
      dirStats[openKey] += 1
      let closed = false
      const markClosed = () => {
        if (!closed) {
          closed = true
          dirStats[openKey] -= 1
        }
      }
      const read = async () => {
        const entry = await handle.read()
        if (entry) {
          dirStats[readKey] += 1
        }
        return entry
      }
      const readSync = () => {
        const entry = handle.readSync()
        if (entry) {
          dirStats[readKey] += 1
        }
        return entry
      }
      const close = async () => {
        await handle.close()
        markClosed()
      }
      const closeSync = () => {
        handle.closeSync()
        markClosed()
      }
      return {
        get path() {
          return handle.path
        },
        read,
        readSync,
        close,
        closeSync,
        async *[Symbol.asyncIterator]() {
          try {
            for (let entry = await read(); entry; entry = await read()) {
              yield entry
            }
          } finally {
            await close()
          }
        }
      }
    }
    const count =
      (name: string, fn: (...args: never[]) => unknown) =>
      (...args: never[]) => {
        calls.push(name)
        if (name === 'stat' && stall.stat) {
          return new Promise(() => {})
        }
        const isVirtual =
          virtualDir.count > 0 &&
          (name === 'readdir' || name === 'opendir') &&
          args[0] === virtualDir.path
        const result = isVirtual
          ? name === 'readdir'
            ? Promise.resolve(
                Array.from({ length: virtualDir.count }, (_, index) => virtualDirent(index + 1))
              )
            : Promise.resolve(createVirtualDirHandle(virtualDir.path, virtualDir.count))
          : fn(...args)
        if (name === 'readdir') {
          return Promise.resolve(result).then((entries) => {
            if (Array.isArray(entries)) {
              dirStats.entriesEnumerated += entries.length
            }
            return entries
          })
        }
        if (name === 'readdirSync') {
          if (Array.isArray(result)) {
            dirStats.entriesEnumerated += result.length
          }
          return result
        }
        if (name === 'opendir') {
          return Promise.resolve(result).then((handle) =>
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fs.opendir resolves to a Dir satisfying DirectoryHandle.
            wrapDirectoryHandle(handle as OpenDirectory.DirectoryHandle, 'fs')
          )
        }
        if (name === 'opendirSync') {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fs.opendirSync returns a Dir satisfying DirectoryHandle.
          return wrapDirectoryHandle(result as OpenDirectory.DirectoryHandle, 'fs')
        }
        if (name === 'stat' && freezeDir.active) {
          return Promise.resolve(result).then((info) => {
            if (
              !info ||
              typeof info !== 'object' ||
              !('isDirectory' in info) ||
              typeof info.isDirectory !== 'function' ||
              !info.isDirectory()
            ) {
              return info
            }
            return Object.assign(Object.create(Object.getPrototypeOf(info)), info, {
              size: 'size' in info && typeof info.size === 'bigint' ? 0n : 0,
              mtimeNs: 1n,
              ctimeNs: 1n,
              mtimeMs: 1,
              ctimeMs: 1
            })
          })
        }
        return result
      }
    return { calls, count, stall, freezeDir, dirStats, virtualDir, wrapDirectoryHandle }
  }
)
vi.mock('../../shared/open-directory', async (importOriginal) => {
  const mod = await importOriginal<typeof OpenDirectory>()
  return {
    ...mod,
    openDirectory: async (...args: Parameters<typeof mod.openDirectory>) =>
      wrapDirectoryHandle(await mod.openDirectory(...args), 'handle')
  }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof Promises>()
  return {
    ...fs,
    stat: count('stat', fs.stat),
    open: count('open', fs.open),
    readFile: count('readFile', fs.readFile),
    readdir: count('readdir', fs.readdir),
    opendir: count('opendir', fs.opendir)
  }
})
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof Fs>()
  return {
    ...fs,
    readdirSync: count('readdirSync', fs.readdirSync),
    opendirSync: count('opendirSync', fs.opendirSync)
  }
})
afterEach(async () => {
  stall.stat = false
  freezeDir.active = false
  dirStats.entriesEnumerated = 0
  dirStats.handleReads = 0
  dirStats.openDirs = 0
  dirStats.openFsDirs = 0
  virtualDir.path = ''
  virtualDir.count = 0
  vi.useRealTimers()
  vi.restoreAllMocks()
  await cleanupAntigravityReconcileHarnesses()
})

const prompt = (step_index: number, content: string) =>
  JSON.stringify({
    step_index,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    content: `<USER_REQUEST>${content}</USER_REQUEST>`
  })
const reply = (step_index: number, content: string, status = 'DONE') =>
  JSON.stringify({ step_index, source: 'MODEL', type: 'PLANNER_RESPONSE', status, content })
const base = [prompt(0, 'Start'), reply(1, 'Answer')]
const outside = [prompt(2, 'Outside'), reply(3, 'Terminal')]

async function setup(name: string, warm: boolean) {
  const sessionId = name + randomUUID()
  const h = await setupAntigravityReconcileHarness(sessionId)
  const opened = await h.openAtRest()
  ANTIGRAVITY_LAUNCH_SPEC.forgetAtRestHistory?.(sessionId)
  const { journal } = opened
  const { turnItem, userItem } = await seedCompletedNativeTurn(journal, {
    sessionId,
    clientMessageId: 'first',
    prompt: 'Start',
    reply: 'Answer',
    turnIndex: 1
  })
  const logs = join(
    antigravitySessionSlotDir(getProfileUserDataPath(), sessionId),
    'brain',
    provider,
    '.system_generated',
    'logs'
  )
  const chunks = join(logs, 'chunks', 'transcript_full')
  await mkdir(chunks, { recursive: true })
  const write = (path: string, rows: string[]) =>
    writeFile(join(logs, path), `${rows.join('\n')}\n`)
  const writeAccount = (path: string, rows: string[]) =>
    writeFile(join(h.logsDir, path), `${rows.join('\n')}\n`)
  const view = { ...h.view, ownerObservation: { ...h.view.ownerObservation } }
  if (warm) {
    view.ownerObservation.claimStatus = 'live'
    opened.child = { generation: 'one', fence: 1, phase: 'ready' }
    opened.lastProviderTurnCommit = {
      generation: 'one',
      fence: 1,
      epoch: journal.cursor().epoch,
      committedAt: TEST_NOW,
      turns: [
        {
          turnId: `p:${provider}:prompt:first`,
          itemId: turnItem.itemId,
          userItemId: userItem.itemId
        }
      ]
    }
  }
  const registration = h.agents.registration('antigravity')!
  let flight = Promise.withResolvers<void>()
  const adapter = {
    ...registration.adapter,
    proveExternalHistoryAdvance: async (
      input: Parameters<NonNullable<typeof ANTIGRAVITY_LAUNCH_SPEC.proveExternalHistoryAdvance>>[0]
    ) => {
      try {
        return await ANTIGRAVITY_LAUNCH_SPEC.proveExternalHistoryAdvance!(input)
      } finally {
        flight.resolve()
      }
    },
    reconcileAtRestHistory: async (
      input: Parameters<NonNullable<typeof ANTIGRAVITY_LAUNCH_SPEC.reconcileAtRestHistory>>[0]
    ) => {
      try {
        await ANTIGRAVITY_LAUNCH_SPEC.reconcileAtRestHistory!(input)
      } finally {
        flight.resolve()
      }
    }
  }
  const sessions = Object.assign(new Map([[sessionId, opened]]), {
    observeConversationPublications: () => () => {}
  })
  const tasks = new StructuredAgentSessionTaskQueue()
  const scheduler = scheduleOpenStructuredAgentSessionAtRestHistory(() => ({
    sessions,
    tasks,
    runtimeState: { startFlights: new Set<string>() },
    deps: {
      logger: h.logger,
      agents: { registration: () => ({ ...registration, adapter }) },
      store: { ...h.store, getConversation: () => view }
    },
    retireIdleChild: async () => {
      calls.push('retire')
      return false
    }
  }))
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  let shown!: (visible: boolean) => void
  const close = await scheduler.subscribe(
    {
      id: 'viewer',
      sessionId,
      liveTextViewer: 'viewer',
      liveTextShown: false,
      emit: () => {},
      onLiveTextShown: (set) => {
        shown = set
      }
    },
    async (input) => {
      input.onLiveTextShown?.(() => {})
      return () => {}
    }
  )
  const request = ReaderSlot.prototype.request
  vi.spyOn(ReaderSlot.prototype, 'request').mockImplementation(function (
    this: ReaderSlot,
    ...args
  ) {
    calls.push('journal')
    return request.apply(this, args)
  })
  const focus = async (reveal = false) => {
    flight = Promise.withResolvers<void>()
    await vi.advanceTimersByTimeAsync(31000)
    calls.length = 0
    dirStats.entriesEnumerated = 0
    dirStats.handleReads = 0
    if (reveal) {
      shown(false)
    }
    shown(true)
    await vi.advanceTimersByTimeAsync(350)
    await flight.promise
    await vi.advanceTimersByTimeAsync(0)
    return [...calls]
  }
  return {
    focus,
    write,
    writeAccount,
    logs,
    journal,
    close,
    turnItem,
    opened,
    view,
    shown,
    finished: () => flight.promise
  }
}

const mono = 'transcript_full.jsonl'
const streamsDirectories = process.platform !== 'win32'
const dirListCall = streamsDirectories ? 'opendir' : 'readdir'
const chunk = (n: number) =>
  join('chunks', 'transcript_full', `${String(n).padStart(5, '0')}.jsonl`)

it.each([300, 3000, 30000])(
  'only stats an unchanged %i-row transcript on shown and focus demand',
  async (rows) => {
    for (const warm of [true, false]) {
      const { write, focus, close, journal } = await setup(`focus-${rows}-${warm}`, warm)
      try {
        const body = [
          base[0]!,
          ...Array.from({ length: rows - 2 }, (_, i) =>
            JSON.stringify({ step_index: i + 2, type: 'GENERIC', source: 'MODEL', status: 'DONE' })
          ),
          base[1]!
        ]
        await write(mono, body)
        const first = await focus()
        expect(first[0]).toBe('stat')
        expect(first).toContain('open')
        await journal.appendItem(
          { provider: 'orca', clientMessageId: 'noise' },
          { kind: 'status', text: 'Updated' },
          { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
        for (const reveal of [true, false]) {
          for (let i = 0; i < 100; i++) {
            expect(await focus(reveal)).toEqual(['stat'])
          }
        }
      } finally {
        close()
        vi.restoreAllMocks()
        vi.useRealTimers()
      }
    }
  }
)

it('checks chunk membership, earlier file edits and full transcript promotion before idle work', async () => {
  const { write, focus, close, journal, turnItem } = await setup('focus-chunks', true)
  try {
    await journal.appendItem(
      { provider: 'orca', clientMessageId: 'steer' },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Try again' }] },
      { fence: 1, turnScope: { kind: 'turn', turnItemId: turnItem.itemId } }
    )
    await write('transcript.jsonl', base)
    expect(await focus()).toContain('open')
    const compact = await focus()
    expect(compact.every((call) => call === 'stat' || call === dirListCall)).toBe(true)
    await write(chunk(1), base)
    expect(await focus()).toContain(dirListCall)
    expect(await focus()).toEqual(['stat', dirListCall, 'stat'])
    await write(chunk(2), [outside[0]!, reply(3, 'Partial', 'RUNNING')])
    const partial = await focus()
    expect(partial).toContain('open')
    expect(partial).not.toContain('retire')
    expect(await focus()).toEqual(['stat', dirListCall, 'stat', 'stat'])
    await write(chunk(2), [prompt(2, 'Start'), reply(3, 'Answer')])
    expect(await focus()).not.toContain('retire')
    await write(chunk(1), [base[0]!, reply(1, 'Correction')])
    await write(chunk(2), [
      outside[0]!,
      JSON.stringify({
        step_index: 3,
        type: 'SYSTEM_MESSAGE',
        source: 'SYSTEM',
        status: 'DONE',
        content: 'Server restarted'
      }),
      reply(4, 'Terminal')
    ])
    expect(await focus()).not.toContain('retire')
    await write(chunk(1), [
      ...base,
      JSON.stringify({ type: 'GENERIC', step_index: 7, status: 'ERROR' }),
      JSON.stringify({ type: 'GENERIC', status: 'CANCELLED' })
    ])
    const changed = await focus()
    expect(changed[0]).toBe('stat')
    expect(changed.indexOf('open')).toBeGreaterThan(0)
    expect(changed.indexOf('journal')).toBeGreaterThan(changed.indexOf('open'))
    expect(changed.at(-1)).toBe('retire')
    await write(mono, base)
    expect(await focus()).not.toContain('retire')
    expect(await focus()).toEqual(['stat'])
  } finally {
    close()
  }
})

it('rechecks large journal bounds only when the source or settled identity changes', async () => {
  const { focus, write, journal, close, opened } = await setup('focus-large', true)
  try {
    const visit = journal.reads.visitItems.bind(journal.reads)
    vi.spyOn(journal.reads, 'visitItems').mockImplementationOnce((options, cb) =>
      visit(options, (...row) => {
        for (let i = 0; i < 16385; i++) {
          cb(...row)
        }
      })
    )
    await write(mono, [...base, ...outside])
    const first = await focus()
    expect(first).toContain('journal')
    expect(first).not.toContain('retire')
    expect(await focus()).toEqual(['stat'])
    opened.child = { ...opened.child!, generation: 'two' }
    opened.lastProviderTurnCommit = { ...opened.lastProviderTurnCommit!, generation: 'two' }
    expect(await focus()).toContain('retire')
  } finally {
    close()
  }
})

it('reuses a proven advance while dispatch holds the child, then retries retirement', async () => {
  const { focus, write, opened, close, journal } = await setup('focus-held', true)
  try {
    await write(mono, [...base, ...outside])
    expect(await focus()).toContain('retire')
    let blocked = true
    opened.lastProviderTurnCommit!.dispatchBlocked = () => blocked
    for (let i = 0; i < 100; i++) {
      expect(await focus()).toEqual(['stat'])
    }
    blocked = false
    expect(await focus()).toEqual(['stat', 'retire'])
    await journal.appendItem(
      { provider: 'orca', clientMessageId: 'running' },
      { kind: 'turn', turnId: 'active', state: 'running' },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    const active = await focus()
    expect(active).toContain('journal')
    expect(active).not.toContain('retire')
    expect(await focus()).toEqual(['stat'])
    await journal.appendItem(
      { provider: 'orca', clientMessageId: 'running' },
      { kind: 'turn', turnId: 'active', state: 'completed' },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    expect(await focus()).toContain('journal')
  } finally {
    close()
  }
})

it('requires the final assistant of each new exchange after step replacement', async () => {
  const { focus, write, close } = await setup('focus-replay', true)
  try {
    const tool = JSON.stringify({
      step_index: 3,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: 'Working',
      tool_calls: [{ name: 'inspect' }]
    })
    await write(mono, [...base, outside[0]!, tool, base[1]!])
    expect(await focus()).not.toContain('retire')
    await write(mono, [
      ...base,
      outside[0]!,
      reply(3, 'Failed', 'ERROR'),
      prompt(4, 'Again'),
      reply(5, 'Done')
    ])
    expect(await focus()).not.toContain('retire')
    const toolOnly = JSON.stringify({
      step_index: 4,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      tool_calls: [{ name: 'inspect' }]
    })
    const unfinished = [...base, ...outside, toolOnly, base[1]!]
    await write(mono, unfinished)
    expect(await focus()).not.toContain('retire')
    await write(mono, [...unfinished, outside[1]!, prompt(5, 'Next'), reply(6, 'Done')])
    expect(await focus()).not.toContain('retire')
    await write(mono, [...unfinished, reply(4, 'Finished')])
    expect(await focus()).toContain('retire')
    await write(mono, [...base, outside[0]!, tool, base[1]!, reply(3, 'Done')])
    expect(await focus()).toContain('retire')
  } finally {
    close()
  }
})

it('frees the live proof flight at the existing deadline when a transcript stat stalls', async () => {
  const { shown, finished, focus, write, close } = await setup('focus-deadline', true)
  try {
    await write(mono, base)
    calls.length = 0
    stall.stat = true
    shown(true)
    await vi.advanceTimersByTimeAsync(350)
    expect(calls).toEqual(['stat'])
    let ended = false
    void finished().then(() => {
      ended = true
    })
    await vi.advanceTimersByTimeAsync(10000)
    expect(ended).toBe(true)
    stall.stat = false
    expect(await focus()).toContain('open')
  } finally {
    close()
  }
})

it('re-checks skipped oversized chunk directories with frozen stamps when 257 chunks drop to 256', async () => {
  const { focus, write, writeAccount, logs, close } = await setup('focus-oversized', true)
  try {
    freezeDir.active = true
    await writeAccount(mono, base)
    await write(chunk(1), base)
    for (let i = 2; i <= 255; i++) {
      await write(chunk(i), [
        JSON.stringify({ step_index: i, type: 'GENERIC', source: 'MODEL', status: 'DONE' })
      ])
    }
    await write(chunk(256), [prompt(256, 'Outside'), reply(257, 'Terminal')])
    await write(chunk(257), [
      JSON.stringify({ step_index: 258, type: 'GENERIC', source: 'MODEL', status: 'DONE' })
    ])

    const fallback = await focus()
    expect(fallback).toContain('open')
    expect(fallback).not.toContain('retire')

    const unchanged = await focus()
    expect(unchanged).not.toContain('open')
    expect(unchanged).not.toContain('readFile')
    expect(unchanged).not.toContain('journal')
    expect(unchanged).not.toContain('retire')
    expect(unchanged.filter((call) => call === dirListCall)).toHaveLength(1)
    expect(unchanged.every((call) => call === 'stat' || call === dirListCall)).toBe(true)
    expect(dirStats.entriesEnumerated).toBe(257)
    expect(dirStats.handleReads).toBe(257)
    expect(dirStats.openDirs).toBe(0)
    expect(dirStats.openFsDirs).toBe(0)

    await unlink(join(logs, chunk(257)))
    const promoted = await focus()
    expect(promoted).toContain('open')
    expect(promoted).toContain('retire')
    expect(dirStats.openDirs).toBe(0)
    expect(dirStats.openFsDirs).toBe(0)

    const steady = await focus()
    expect(steady).not.toContain('open')
    expect(steady).not.toContain('readFile')
    expect(steady).not.toContain('journal')
    expect(steady.filter((call) => call === dirListCall)).toHaveLength(1)
    expect(steady.at(-1)).toBe('retire')
    expect(dirStats.entriesEnumerated).toBe(256)
    expect(dirStats.handleReads).toBe(256)
    expect(dirStats.openDirs).toBe(0)
    expect(dirStats.openFsDirs).toBe(0)
  } finally {
    close()
  }
})

it('bounds chunk-folder enumeration on streaming platforms across 257, 2,570 and 25,700 entries', async () => {
  const { focus, writeAccount, logs, close } = await setup('focus-oversized-scale', true)
  const chunksDir = join(logs, 'chunks', 'transcript_full')
  try {
    freezeDir.active = true
    await writeAccount(mono, base)
    virtualDir.path = chunksDir
    virtualDir.count = 257

    const initial = await focus()
    expect(initial).toContain('open')
    expect(initial).not.toContain('retire')
    expect(dirStats.openDirs).toBe(0)
    expect(dirStats.openFsDirs).toBe(0)

    const enumeratedBySize: number[] = []
    const handleReadsBySize: number[] = []
    const unchangedCallsBySize: string[][] = []
    for (const size of [257, 2_570, 25_700]) {
      virtualDir.count = size
      const unchanged = await focus()
      enumeratedBySize.push(dirStats.entriesEnumerated)
      handleReadsBySize.push(dirStats.handleReads)
      unchangedCallsBySize.push(unchanged)
      expect(dirStats.openDirs).toBe(0)
      expect(dirStats.openFsDirs).toBe(0)
    }
    expect(handleReadsBySize).toEqual([257, 257, 257])
    if (streamsDirectories) {
      expect(enumeratedBySize).toEqual([257, 257, 257])
    } else {
      // openDirectory deliberately uses readdir on Windows (src/shared/open-directory.ts).
      expect(enumeratedBySize).toEqual([257, 2_570, 25_700])
    }
    for (const unchanged of unchangedCallsBySize) {
      expect(unchanged).not.toContain('open')
      expect(unchanged).not.toContain('readFile')
      expect(unchanged).not.toContain('journal')
      expect(unchanged).not.toContain('retire')
      expect(unchanged.filter((call) => call === dirListCall)).toHaveLength(1)
      expect(unchanged.every((call) => call === 'stat' || call === dirListCall)).toBe(true)
    }
  } finally {
    virtualDir.path = ''
    virtualDir.count = 0
    close()
  }
})
