import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildStreamUnsubscribe } from '../../shared/remote-runtime/relay/client/relay-stream-unsubscribe'
import {
  isSafeSwarmTargetPathSyntax,
  isValidSwarmConversationId,
  locateSwarmInBrainDirs,
  SWARM_MAX_FRAME_BYTES
} from './antigravity-swarm-paths'
import { AntigravitySwarmStore } from './antigravity-swarm-store'
import { AntigravitySwarmWatcher } from './antigravity-swarm-watcher'

const tempDirs: string[] = []

function makeTempDir(prefix = 'agy-swarm-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function setupLocalSwarm(rootDir: string, convId: string) {
  const brainDir = join(rootDir, 'brain')
  const convDir = join(brainDir, ...convId.split('/'))
  const swarmDir = join(convDir, '.system_generated', 'swarm')
  mkdirSync(swarmDir, { recursive: true })
  return { brainDir, convDir, swarmDir }
}

describe('antigravity swarm conversation IDs, cross-platform syntax, and locator', () => {
  it('validates flat UUIDs and nested v1/ conversation IDs while rejecting traversal and unsafe chars', () => {
    expect(isValidSwarmConversationId('c915ed87-1168-4d35-be2a-713cd9d9641f')).toBe(true)
    expect(isValidSwarmConversationId('v1/prod_1/alice@corp.io/leaf_42-abc')).toBe(true)

    expect(isValidSwarmConversationId('../escape')).toBe(false)
    expect(isValidSwarmConversationId('v1/prod/alice/../leaf')).toBe(false)
    expect(isValidSwarmConversationId('v1/prod/a..b/leaf')).toBe(false)
    expect(isValidSwarmConversationId('c915ed87%2f1168')).toBe(false)
    expect(isValidSwarmConversationId('c915ed87\0extra')).toBe(false)
    expect(isValidSwarmConversationId('short')).toBe(false)
  })

  it('enforces cross-platform frame/file path syntax (Windows drive paths vs POSIX)', () => {
    expect(
      isSafeSwarmTargetPathSyntax('C:\\Users\\alice\\.gemini\\brain\\c\\shot.png', 'win32')
    ).toBe(true)
    expect(isSafeSwarmTargetPathSyntax('C:/Users/alice/brain/c/shot.png', 'win32')).toBe(true)
    expect(isSafeSwarmTargetPathSyntax('\\\\server\\share\\shot.png', 'win32')).toBe(false)
    expect(isSafeSwarmTargetPathSyntax('C:\\Users\\alice\\..\\secret.png', 'win32')).toBe(false)
    expect(isSafeSwarmTargetPathSyntax('C:\\Users\\alice\\shot%20.png', 'win32')).toBe(false)
    expect(isSafeSwarmTargetPathSyntax('/home/alice/brain/c/shot.png', 'linux')).toBe(true)
    expect(isSafeSwarmTargetPathSyntax('/home/alice\\evil.png', 'linux')).toBe(false)
    expect(isSafeSwarmTargetPathSyntax('/home/alice/../secret.png', 'linux')).toBe(false)
  })

  it('locates both flat UUID and nested v1/ swarms, and fails closed when a flat leaf is ambiguous', async () => {
    const root = makeTempDir()
    const flatId = '11111111-2222-3333-4444-555555555555'
    const nestedId = 'v1/team/alice@example.com/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    const { brainDir } = setupLocalSwarm(root, flatId)
    writeFileSync(
      join(brainDir, flatId, '.system_generated', 'swarm', 'members.json'),
      '{"members":{}}'
    )

    const nestedSwarm = join(brainDir, ...nestedId.split('/'), '.system_generated', 'swarm')
    mkdirSync(nestedSwarm, { recursive: true })
    writeFileSync(join(nestedSwarm, 'members.json'), '{"members":{}}')

    expect((await locateSwarmInBrainDirs([brainDir], flatId))?.swarmRootConvId).toBe(flatId)
    expect((await locateSwarmInBrainDirs([brainDir], nestedId))?.swarmRootConvId).toBe(nestedId)
    expect(
      (await locateSwarmInBrainDirs([brainDir], 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'))
        ?.swarmRootConvId
    ).toBe(nestedId)

    // Adding a second v1 scope with the same leaf makes bare-leaf lookup ambiguous -> null.
    const dupSwarm = join(
      brainDir,
      'v1',
      'team2',
      'bob',
      'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      '.system_generated',
      'swarm'
    )
    mkdirSync(dupSwarm, { recursive: true })
    writeFileSync(join(dupSwarm, 'members.json'), '{"members":{}}')
    expect(
      await locateSwarmInBrainDirs([brainDir], 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
    ).toBeNull()
  })
})

describe('antigravity swarm store invariants', () => {
  it('supports incremental board tailing, deltas, backward paging, stale rejection, and omits file:// allowlists', async () => {
    const root = makeTempDir()
    const coordId = '11111111-1111-1111-1111-111111111111'
    const workerId = '22222222-2222-2222-2222-222222222222'
    const { brainDir, swarmDir } = setupLocalSwarm(root, coordId)
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        title: 'Store Test',
        members: {
          coordinator: { conversation_id: coordId, role: 'coordinator', model: 'gemini-3' },
          'worker-1': { conversation_id: workerId, role: 'worker', model: 'gemini-3' }
        }
      })
    )
    const boardPath = join(swarmDir, 'board.jsonl')
    writeFileSync(
      boardPath,
      `${[
        JSON.stringify({
          seq: 1,
          agent: 'coordinator',
          text: '@worker-1 start',
          time: '2026-12-14 10:00:00'
        }),
        JSON.stringify({
          seq: 2,
          agent: 'worker-1',
          text: 'working',
          time: '2026-12-14 10:01:00'
        }),
        JSON.stringify({
          seq: 3,
          agent: 'worker-1',
          text: '@coordinator half done',
          time: '2026-12-14 10:02:00'
        })
      ].join('\n')}\n`
    )

    const located = (await locateSwarmInBrainDirs([brainDir], coordId))!
    const store = new AntigravitySwarmStore()
    const first = await store.readSwarm(located, { tail: 2 })
    expect(first.ok).toBe(true)
    if (!first.ok) {
      return
    }
    expect(first.status).toBe('snapshot')
    expect(first.snapshot?.messages.map((m) => m.seq)).toEqual([2, 3])
    expect(first.snapshot?.messagesOffset).toBe(1)
    expect(first.snapshot?.totalMessages).toBe(3)
    expect('allowedFiles' in (first.snapshot ?? {})).toBe(false)

    const same = await store.readSwarm(located, { etag: first.etag })
    expect(same).toEqual({
      ok: true,
      status: 'unchanged',
      etag: first.etag,
      rosterKey: first.rosterKey
    })

    writeFileSync(
      boardPath,
      `${JSON.stringify({
        seq: 4,
        agent: 'coordinator',
        text: 'nice',
        time: '2026-12-14 10:03:00'
      })}\n`,
      { flag: 'a' }
    )
    const delta = await store.readSwarm(located, {
      etag: first.etag,
      rosterKey: first.rosterKey,
      sinceSeq: 3,
      knownCount: 3
    })
    expect(delta.ok).toBe(true)
    if (!delta.ok) {
      return
    }
    expect(delta.status).toBe('delta')
    expect(delta.delta?.messages.map((m) => m.seq)).toEqual([4])
    expect(delta.delta?.totalMessages).toBe(4)
    expect('allowedFiles' in (delta.delta ?? {})).toBe(false)

    const page = await store.readEarlierMessages(located, {
      rosterKey: delta.rosterKey!,
      before: 2,
      beforeSeq: 3,
      limit: 2
    })
    expect(page.ok).toBe(true)
    if (!page.ok) {
      return
    }
    expect(page.offset).toBe(0)
    expect(page.messages?.map((m) => m.seq)).toEqual([1, 2])

    const stale = await store.readEarlierMessages(located, {
      rosterKey: 'wrong-key',
      before: 2,
      beforeSeq: 3
    })
    expect(stale).toEqual({ ok: true, stale: true, rosterKey: delta.rosterKey })
  })

  it('retains last-good view.json on malformed or oversized writes and clears on delete', async () => {
    const root = makeTempDir()
    const coordId = '33333333-3333-3333-3333-333333333333'
    const { brainDir, swarmDir } = setupLocalSwarm(root, coordId)
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        members: { coordinator: { conversation_id: coordId, role: 'coordinator' } }
      })
    )
    const viewPath = join(swarmDir, 'view.json')
    writeFileSync(viewPath, JSON.stringify({ headline: 'Good Headline', version: 1 }))

    const located = (await locateSwarmInBrainDirs([brainDir], coordId))!
    const store = new AntigravitySwarmStore()

    const r1 = await store.readSwarm(located)
    expect(r1.ok && r1.snapshot?.view?.headline).toBe('Good Headline')
    expect(r1.ok && r1.snapshot?.viewError).toBe('')

    writeFileSync(viewPath, '{"headline": "broken')
    const r2 = await store.readSwarm(located)
    expect(r2.ok && r2.snapshot?.view?.headline).toBe('Good Headline')
    expect(r2.ok && r2.snapshot?.viewError).toBe('invalid')

    writeFileSync(viewPath, JSON.stringify({ headline: 'x'.repeat(70 * 1024) }))
    const r3 = await store.readSwarm(located)
    expect(r3.ok && r3.snapshot?.view?.headline).toBe('Good Headline')
    expect(r3.ok && r3.snapshot?.viewError).toBe('too_large')

    unlinkSync(viewPath)
    const r4 = await store.readSwarm(located)
    expect(r4.ok && r4.snapshot?.view).toBeNull()
    expect(r4.ok && r4.snapshot?.viewError).toBe('')
  })

  it('reconciles flat and nested v1/ SUBAGENT_STATE_KILLED over stale members.json and resolves git HEAD safely', async () => {
    const root = makeTempDir()
    const coordId = '44444444-4444-4444-4444-444444444444'
    const flatWorkerId = '55555555-5555-5555-5555-555555555555'
    const nestedWorkerId = 'v1/prod/alice@example.com/nested-worker-1'
    const { brainDir, convDir, swarmDir } = setupLocalSwarm(root, coordId)

    const gitWorktree = join(root, 'wt-share')
    const gitDir = join(root, 'fake-gitdir')
    mkdirSync(gitWorktree, { recursive: true })
    mkdirSync(gitDir, { recursive: true })
    writeFileSync(join(gitWorktree, '.git'), `gitdir: ${gitDir}\n`)
    writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/feat/agy-swarm-support\n')

    const folderWs = join(root, 'folder-workspace')
    mkdirSync(folderWs, { recursive: true })

    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        members: {
          coordinator: {
            conversation_id: coordId,
            role: 'coordinator',
            workspace_mode: 'share',
            workspace: folderWs
          },
          'worker-1': {
            conversation_id: flatWorkerId,
            role: 'worker',
            killed: false,
            workspace_mode: 'share',
            workspace: gitWorktree
          },
          'worker-2': {
            conversation_id: nestedWorkerId,
            role: 'worker',
            killed: false
          }
        }
      })
    )
    const subagentsDir = join(convDir, '.system_generated', 'subagents')
    mkdirSync(join(subagentsDir, 'v1', 'prod', 'alice@example.com'), { recursive: true })
    writeFileSync(
      join(subagentsDir, `${flatWorkerId}.json`),
      JSON.stringify({ state: 'SUBAGENT_STATE_KILLED' })
    )
    writeFileSync(
      join(subagentsDir, 'v1', 'prod', 'alice@example.com', 'nested-worker-1.json'),
      JSON.stringify({ state: 'SUBAGENT_STATE_KILLED' })
    )

    const located = (await locateSwarmInBrainDirs([brainDir], coordId))!
    const store = new AntigravitySwarmStore()
    const res = await store.readSwarm(located)
    expect(res.ok).toBe(true)
    if (!res.ok) {
      return
    }
    const worker1 = res.snapshot?.members.find((m) => m.name === 'worker-1')
    const worker2 = res.snapshot?.members.find((m) => m.name === 'worker-2')
    const coord = res.snapshot?.members.find((m) => m.name === 'coordinator')
    expect(worker1?.killed).toBe(true)
    expect(worker1?.status).toBe('killed')
    expect(worker1?.branch).toBe('feat/agy-swarm-support')
    expect(worker2?.killed).toBe(true)
    expect(worker2?.status).toBe('killed')
    expect(coord?.branch).toBeUndefined()
  })

  it('handles non-local swarm.json anchors gracefully without crashing', async () => {
    const root = makeTempDir()
    const coordId = '66666666-6666-6666-6666-666666666666'
    const { brainDir, swarmDir } = setupLocalSwarm(root, coordId)
    writeFileSync(
      join(swarmDir, 'swarm.json'),
      JSON.stringify({ backend: 'remote-board', swarm_id: 'remote-123', db: 'main-db' })
    )

    const located = (await locateSwarmInBrainDirs([brainDir], coordId))!
    expect(located.hasAnchor).toBe(true)
    expect(located.hasMembers).toBe(false)

    const store = new AntigravitySwarmStore()
    const res = await store.readSwarm(located)
    expect(res.ok).toBe(true)
    if (!res.ok) {
      return
    }
    expect(res.status).toBe('snapshot')
    expect(res.snapshot?.sourceAnchor).toEqual({
      backend: 'remote-board',
      swarmId: 'remote-123',
      db: 'main-db',
      isLocal: false
    })
    expect(res.snapshot?.members).toEqual([])
  })

  it('enforces readFrame security boundaries and supports chunked reads', async () => {
    const root = makeTempDir()
    const coordId = '77777777-7777-7777-7777-777777777777'
    const workerId = '88888888-8888-8888-8888-888888888888'
    const { brainDir, convDir, swarmDir } = setupLocalSwarm(root, coordId)

    const validPng = join(convDir, 'valid.png')
    const unlistedPng = join(convDir, 'unlisted.png')
    const outsideSecret = join(root, 'outside.png')
    const symlinkEscape = join(convDir, 'escape.png')
    const oversizedPng = join(convDir, 'huge.png')
    const dirAsPng = join(convDir, 'dir.png')

    const payload = Buffer.from('0123456789ABCDEF')
    writeFileSync(validPng, payload)
    writeFileSync(unlistedPng, payload)
    writeFileSync(outsideSecret, Buffer.from('SECRET'))
    symlinkSync(outsideSecret, symlinkEscape)
    writeFileSync(oversizedPng, Buffer.alloc(SWARM_MAX_FRAME_BYTES + 1))
    mkdirSync(dirAsPng)

    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        members: {
          coordinator: { conversation_id: coordId, role: 'coordinator' },
          'worker-1': { conversation_id: workerId, role: 'worker' }
        }
      })
    )
    writeFileSync(
      join(swarmDir, 'board.jsonl'),
      `${JSON.stringify({
        seq: 1,
        agent: 'worker-1',
        text: [
          `Screenshot: ${validPng} | ok`,
          `Screenshot: ${symlinkEscape} | symlink escape`,
          `Screenshot: ${oversizedPng} | oversized`,
          `Screenshot: ${dirAsPng} | directory`
        ].join('\n')
      })}\n`
    )

    const located = (await locateSwarmInBrainDirs([brainDir], coordId))!
    const store = new AntigravitySwarmStore()

    expect(await store.readFrame(located, { framePath: symlinkEscape })).toEqual({
      ok: false,
      error: 'forbidden'
    })
    expect(await store.readFrame(located, { framePath: `${convDir}/../outside.png` })).toEqual({
      ok: false,
      error: 'forbidden'
    })
    expect(await store.readFrame(located, { framePath: `${convDir}/valid%2e.png` })).toEqual({
      ok: false,
      error: 'forbidden'
    })
    expect(await store.readFrame(located, { framePath: `${validPng}\0.png` })).toEqual({
      ok: false,
      error: 'forbidden'
    })
    expect(await store.readFrame(located, { framePath: unlistedPng })).toEqual({
      ok: false,
      error: 'forbidden'
    })
    expect(await store.readFrame(located, { framePath: oversizedPng })).toEqual({
      ok: false,
      error: 'too_large'
    })
    expect(await store.readFrame(located, { framePath: dirAsPng })).toEqual({
      ok: false,
      error: 'forbidden'
    })

    const chunk1 = await store.readFrame(located, {
      framePath: validPng,
      offset: 0,
      windowBytes: 6
    })
    expect(chunk1).toEqual({
      ok: true,
      mimeType: 'image/png',
      base64: payload.subarray(0, 6).toString('base64'),
      byteOffset: 0,
      totalBytes: 16,
      complete: false,
      etag: expect.any(String)
    })
    const chunk2 = await store.readFrame(located, {
      framePath: validPng,
      offset: 6,
      windowBytes: 12
    })
    expect(chunk2).toEqual({
      ok: true,
      mimeType: 'image/png',
      base64: payload.subarray(6).toString('base64'),
      byteOffset: 6,
      totalBytes: 16,
      complete: true,
      etag: chunk1.ok ? chunk1.etag : ''
    })
  })

  it('matches worker membership against parsed roster entries rather than swarm titles', async () => {
    const root = makeTempDir()
    const decoyId = 'aaaaaaaa-1111-1111-1111-111111111111'
    const realCoordId = 'bbbbbbbb-2222-2222-2222-222222222222'
    const workerId = 'cccccccc-3333-3333-3333-333333333333'
    const { brainDir, swarmDir: decoyDir } = setupLocalSwarm(root, decoyId)

    writeFileSync(
      join(decoyDir, 'members.json'),
      JSON.stringify({
        title: `Investigating ${workerId}`,
        members: { coordinator: { conversation_id: decoyId, role: 'coordinator' } }
      })
    )
    // Verify decoy alone never matches before creating the real swarm.
    expect(await locateSwarmInBrainDirs([brainDir], workerId)).toBeNull()

    const { swarmDir: realDir } = setupLocalSwarm(root, realCoordId)
    writeFileSync(
      join(realDir, 'members.json'),
      JSON.stringify({
        title: 'Real Swarm',
        members: {
          coordinator: { conversation_id: realCoordId, role: 'coordinator' },
          worker: { conversation_id: workerId, role: 'worker' }
        }
      })
    )

    const located = await locateSwarmInBrainDirs([brainDir], workerId)
    expect(located?.swarmRootConvId).toBe(realCoordId)
  })

  it('bounds caches, enforces serialized reply budgets (incl. escape-heavy text), and recovers watcher cursors', async () => {
    const root = makeTempDir()
    const coordA = 'dddddddd-1111-1111-1111-111111111111'
    const coordB = 'eeeeeeee-2222-2222-2222-222222222222'
    const { brainDir, swarmDir: dirA } = setupLocalSwarm(root, coordA)
    const { swarmDir: dirB } = setupLocalSwarm(root, coordB)

    const bigText = 'x'.repeat(2048)
    const escapeHeavy = `${'\n'.repeat(2500)}${'"'.repeat(1500)}`
    writeFileSync(
      join(dirA, 'members.json'),
      JSON.stringify({ members: { coordinator: { conversation_id: coordA, role: 'coordinator' } } })
    )
    writeFileSync(
      join(dirA, 'board.jsonl'),
      `${[
        JSON.stringify({ seq: 1, agent: 'coordinator', text: escapeHeavy }),
        ...Array.from({ length: 11 }, (_, i) =>
          JSON.stringify({ seq: i + 2, agent: 'coordinator', text: `${i + 2}:${bigText}` })
        )
      ].join('\n')}\n`
    )
    writeFileSync(join(dirA, 'view.json'), JSON.stringify({ headline: 'A', version: 1 }))

    writeFileSync(
      join(dirB, 'members.json'),
      JSON.stringify({ members: { coordinator: { conversation_id: coordB, role: 'coordinator' } } })
    )
    writeFileSync(
      join(dirB, 'board.jsonl'),
      `${JSON.stringify({ seq: 1, agent: 'coordinator', text: bigText })}\n`
    )
    writeFileSync(join(dirB, 'view.json'), JSON.stringify({ headline: 'B', version: 1 }))

    const locA = (await locateSwarmInBrainDirs([brainDir], coordA))!
    const locB = (await locateSwarmInBrainDirs([brainDir], coordB))!
    const store = new AntigravitySwarmStore({ maxBoardBytes: 4096, maxViewEntries: 1 })

    const snapA = await store.readSwarm(locA, { tail: 2 })
    expect(snapA.ok && snapA.status === 'snapshot').toBe(true)
    if (!snapA.ok || !snapA.snapshot) {
      throw new Error('Expected initial snapshot for A')
    }
    const pageBudget = 5000
    const page = await store.readEarlierMessages(locA, {
      rosterKey: snapA.snapshot.rosterKey,
      before: 10,
      beforeSeq: 11,
      limit: 8,
      fromSeq: 1,
      maxReplyBytes: pageBudget
    })
    expect(page.ok && !page.stale && !page.notFound && Array.isArray(page.messages)).toBe(true)
    if (!page.ok || !page.messages) {
      throw new Error('Expected bounded history page')
    }
    expect(page.messages.length).toBeGreaterThanOrEqual(1)
    expect(page.messages.length).toBeLessThan(8)
    expect(Buffer.byteLength(JSON.stringify(page), 'utf8')).toBeLessThanOrEqual(pageBudget)

    // Single escape-heavy post fallback must fit serialized JSON budget.
    const escapeBudget = 4000
    const escapedPage = await store.readEarlierMessages(locA, {
      rosterKey: snapA.snapshot.rosterKey,
      before: 1,
      beforeSeq: 2,
      limit: 1,
      maxReplyBytes: escapeBudget
    })
    expect(escapedPage.ok && escapedPage.messages?.length === 1).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(escapedPage), 'utf8')).toBeLessThanOrEqual(escapeBudget)

    // View LRU eviction must invalidate ETag when last-good fallback is evicted.
    writeFileSync(join(dirA, 'view.json'), JSON.stringify({ headline: 'z'.repeat(70 * 1024) }))
    const oversizedWithFallback = await store.readSwarm(locA)
    expect(oversizedWithFallback.ok && oversizedWithFallback.snapshot?.view?.headline).toBe('A')
    const savedEtag = oversizedWithFallback.ok ? oversizedWithFallback.etag : undefined
    expect(savedEtag).toBeDefined()

    await store.readSwarm(locB)
    expect(store.getCacheStats().views).toBe(1)
    expect(store.getCacheStats().boards).toBe(1)

    const afterEvict = await store.readSwarm(locA, { etag: savedEtag })
    expect(afterEvict.ok && afterEvict.status).toBe('snapshot')
    if (!afterEvict.ok || !afterEvict.snapshot) {
      throw new Error('Expected snapshot invalidation after view LRU eviction')
    }
    expect(afterEvict.snapshot.view).toBeNull()

    // Watcher cursor recovery: reject first emit via throw without advancing cursor, then recover on next tick.
    const watcher = new AntigravitySwarmWatcher(store)
    const received: string[] = []
    let failFirst = true
    let resolveRecovered!: () => void
    const recovered = new Promise<void>((resolve) => {
      resolveRecovered = resolve
    })
    const unsub = watcher.subscribe(
      `session:${coordB}`,
      async () => ({ ok: true, located: locB }),
      {
        emit: (ev) => {
          received.push(ev.type)
          if (failFirst && ev.type === 'snapshot') {
            failFirst = false
            throw new Error('transport rejected')
          }
          if (ev.type === 'snapshot') {
            resolveRecovered()
          }
        }
      }
    )
    await recovered
    unsub()
    expect(received.filter((t) => t === 'snapshot').length).toBeGreaterThanOrEqual(2)

    expect(
      buildStreamUnsubscribe(
        'antigravitySwarm.subscribe',
        { target: { kind: 'session', sessionId: 's1' } },
        'req-9'
      )
    ).toEqual({
      method: 'antigravitySwarm.unsubscribe',
      params: { subscriptionId: 'req-9' }
    })
  })

  it('detects same-size transcript edits before the tail and keeps ETag stable across racy-window expiry', async () => {
    const root = makeTempDir()
    const coordId = 'ffffffff-1111-1111-1111-111111111111'
    const { brainDir, convDir, swarmDir } = setupLocalSwarm(root, coordId)
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        members: { coordinator: { conversation_id: coordId, role: 'coordinator' } }
      })
    )
    const trDir = join(convDir, '.system_generated', 'logs')
    mkdirSync(trDir, { recursive: true })
    const trPath = join(trDir, 'transcript.jsonl')
    const pad = 'p'.repeat(320)
    const makeLine = (label: string) =>
      `${JSON.stringify({
        step_index: 0,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'run_command', args: { toolSummary: `"${label}"` } }],
        content: pad
      })}\n`

    writeFileSync(trPath, makeLine('Build alpha'))
    const fixedTime = new Date(Date.now())
    utimesSync(trPath, fixedTime, fixedTime)

    const located = (await locateSwarmInBrainDirs([brainDir], coordId))!
    const store = new AntigravitySwarmStore()
    const first = await store.readSwarm(located)
    expect(first.ok && first.snapshot?.members[0]?.activity).toBe('Build alpha')
    const firstEtag = first.ok ? first.etag : undefined

    // Same-size, same-mtime rewrite whose change occurs >300 chars before EOF.
    writeFileSync(trPath, makeLine('Build bravo'))
    utimesSync(trPath, fixedTime, fixedTime)
    const second = await store.readSwarm(located, { etag: firstEtag })
    expect(second.ok && second.status === 'snapshot').toBe(true)
    if (!second.ok || !second.snapshot) {
      throw new Error('Expected snapshot after same-size mid-line transcript rewrite')
    }
    expect(second.snapshot.members[0]?.activity).toBe('Build bravo')

    // Once mtime ages past the racy window with identical content, ETag must remain unchanged.
    const oldTime = new Date(Date.now() - 10_000)
    utimesSync(trPath, oldTime, oldTime)
    const aged1 = await store.readSwarm(located)
    expect(aged1.ok && aged1.etag).toBeDefined()
    const aged2 = await store.readSwarm(located, { etag: aged1.ok ? aged1.etag : undefined })
    expect(aged2.ok && aged2.status).toBe('unchanged')
  })
})
