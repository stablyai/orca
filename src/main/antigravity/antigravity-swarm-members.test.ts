import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DirectiveApplyContext, SwarmSyncState } from './antigravity-child-directive-handler'
import { AntigravityChildRoster } from './antigravity-child-roster'
import { syncAntigravitySwarmMembers } from './antigravity-swarm-kill-reconciliation'
import { readSwarmMembersFile } from './antigravity-swarm-members'

const tempDirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function memberState(member: Record<string, unknown>): Promise<string | undefined> {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-swarm-'))
  tempDirs.push(dir)
  const membersPath = join(dir, 'members.json')
  writeFileSync(
    membersPath,
    JSON.stringify({
      members: {
        monitor: { conversation_id: 'monitor-conv', role: 'worker', phase: 'RUNNING', ...member }
      }
    })
  )
  const read = await readSwarmMembersFile(membersPath, { mtimeMs: 0, size: 0 })
  return read.kind === 'snapshot' ? read.members[0]?.state : undefined
}

describe('Swarm members.json state', () => {
  it('reads a member parked on any post as idle, and one a post woke as working', async () => {
    expect(await memberState({ wake_mode: 'anything', killed: false })).toBe('idle')
    expect(await memberState({ wake_mode: 'mentions', killed: false })).toBe('idle')
    expect(await memberState({ wake_mode: 'working', killed: false })).toBe('working')
  })

  it('rereads a same-size rewrite that kept the mtime of the cached read until the mtime ages', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-agy-swarm-'))
    tempDirs.push(dir)
    const membersPath = join(dir, 'members.json')
    const roster = (conversationId: string): string =>
      JSON.stringify({ members: { w: { conversation_id: conversationId, phase: 'RUNNING' } } })
    // Whole-millisecond mtimes survive the utimes round trip exactly.
    const pinMtime = (mtimeMs: number): void =>
      utimesSync(membersPath, new Date(mtimeMs), new Date(mtimeMs))
    const tick = 1_800_000_000_000
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(tick)

    writeFileSync(membersPath, roster('worker-b'))
    pinMtime(tick)
    const first = await readSwarmMembersFile(membersPath, { mtimeMs: 0, size: 0 })
    expect(first.kind).toBe('snapshot')
    const cached = first.kind === 'snapshot' ? first.stat : { mtimeMs: 0, size: 0 }

    // One coarse timestamp tick: the rewrite keeps both the size and the mtime.
    writeFileSync(membersPath, roster('worker-c'))
    pinMtime(cached.mtimeMs)
    expect(statSync(membersPath).mtimeMs).toBe(cached.mtimeMs)
    const rewritten = await readSwarmMembersFile(membersPath, cached)
    expect(rewritten.kind === 'snapshot' && rewritten.members.map((m) => m.id)).toEqual([
      'worker-c'
    ])
    const afterRewrite = rewritten.kind === 'snapshot' ? rewritten.stat : cached
    expect(await readSwarmMembersFile(membersPath, afterRewrite)).toMatchObject({
      kind: 'unchanged'
    })

    // Once the mtime is older than any timestamp granularity, an equal stat is trusted without reading.
    pinMtime(tick - 60_000)
    const aged = await readSwarmMembersFile(membersPath, afterRewrite)
    expect(aged.kind).toBe('snapshot')
    const settled = aged.kind === 'snapshot' ? aged.stat : afterRewrite
    expect(settled.contentHash).toBeUndefined()
    writeFileSync(membersPath, roster('worker-d'))
    pinMtime(settled.mtimeMs)
    expect(await readSwarmMembersFile(membersPath, settled)).toEqual({ kind: 'unchanged' })
  })

  it('reapplies a same-tick revert after a snapshot was interrupted mid-apply', async () => {
    const brainDir = mkdtempSync(join(tmpdir(), 'orca-agy-swarm-'))
    tempDirs.push(brainDir)
    const rootId = '5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f'
    const workerId = '6d7e8f9a-0b1c-4d2e-8f3a-4b5c6d7e8f9a'
    const membersPath = join(brainDir, 'members.json')
    // The trailing newline gives 'working' and 'mentions' rosters the same size.
    const working = `${JSON.stringify({ members: { w: { conversation_id: workerId, phase: 'RUNNING', wake_mode: 'working' } } })}\n`
    const idle = JSON.stringify({
      members: { w: { conversation_id: workerId, phase: 'RUNNING', wake_mode: 'mentions' } }
    })
    expect(working.length).toBe(idle.length)
    const tick = 1_800_000_000_000
    const writeRoster = (text: string): void => {
      writeFileSync(membersPath, text)
      utimesSync(membersPath, new Date(tick), new Date(tick))
    }
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(tick)

    const roster = new AntigravityChildRoster(rootId)
    let paused = false
    let pauseOnEmit = false
    const ctx: DirectiveApplyContext = {
      brainDir,
      providerSessionId: rootId,
      roster,
      pendingInvokeLabels: [],
      isDisposed: () => false,
      isPaused: () => paused,
      emitStatus: () => {
        paused ||= pauseOnEmit
      },
      pollChildTranscript: async () => true
    }
    const state: SwarmSyncState = {
      stat: { mtimeMs: 0, size: 0 },
      hasSeenSnapshot: false,
      hasBlockedMembers: false
    }

    writeRoster(working)
    await syncAntigravitySwarmMembers(ctx, membersPath, state)
    expect(roster.get(workerId)?.state).toBe('working')

    // Backpressure pauses the observer while the idle snapshot is half applied.
    writeRoster(idle)
    pauseOnEmit = true
    await syncAntigravitySwarmMembers(ctx, membersPath, state)
    expect(roster.get(workerId)?.state).toBe('idle')

    // Within the same mtime tick the roster reverts to the size-equal working content.
    writeRoster(working)
    paused = pauseOnEmit = false
    await syncAntigravitySwarmMembers(ctx, membersPath, state)
    expect(roster.get(workerId)?.state).toBe('working')
  })
})
