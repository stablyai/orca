import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readSwarmMembersFile } from './antigravity-swarm-members'

const tempDirs: string[] = []

afterEach(() => {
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
})
