import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { acpLaunchInstructions, deliverAntigravityInstructions } from './acp-instructions'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-agy-snapshot-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

const SPEC = {
  agent: 'antigravity' as const,
  instructions: deliverAntigravityInstructions
}

function expectedMeta(text: string) {
  return { antigravity: { systemPrompt: { append: text } } }
}

describe('Antigravity standing-instructions snapshot on reopen', () => {
  it('resends the initial snapshot on reopen while new chats get updated files', async () => {
    const dataDir = await makeTempDir()
    const cwd = await makeTempDir()

    const initial = await acpLaunchInstructions(SPEC, dataDir, {
      sessionId: 'bot-chat-1',
      text: 'SOUL v1\n\nMEMORY v1',
      env: {},
      cwd,
      reopening: false
    })
    expect(initial?.sessionMetaOnReopen).toBe(true)
    expect(initial?.sessionMeta).toEqual(expectedMeta('SOUL v1\n\nMEMORY v1'))

    const reopened = await acpLaunchInstructions(SPEC, dataDir, {
      sessionId: 'bot-chat-1',
      text: 'SOUL v1\n\nMEMORY v2 (edited)',
      env: {},
      cwd,
      reopening: true
    })
    expect(reopened?.sessionMeta).toEqual(expectedMeta('SOUL v1\n\nMEMORY v1'))

    const freshChat = await acpLaunchInstructions(SPEC, dataDir, {
      sessionId: 'bot-chat-2',
      text: 'SOUL v1\n\nMEMORY v2 (edited)',
      env: {},
      cwd,
      reopening: false
    })
    expect(freshChat?.sessionMeta).toEqual(expectedMeta('SOUL v1\n\nMEMORY v2 (edited)'))
  })

  it('records and freezes a legacy reopened chat that has no prior snapshot', async () => {
    const dataDir = await makeTempDir()
    const cwd = await makeTempDir()

    const firstReopen = await acpLaunchInstructions(SPEC, dataDir, {
      sessionId: 'legacy-chat',
      text: 'MEMORY legacy-1',
      env: {},
      cwd,
      reopening: true
    })
    expect(firstReopen?.sessionMeta).toEqual(expectedMeta('MEMORY legacy-1'))

    const secondReopen = await acpLaunchInstructions(SPEC, dataDir, {
      sessionId: 'legacy-chat',
      text: 'MEMORY legacy-2',
      env: {},
      cwd,
      reopening: true
    })
    expect(secondReopen?.sessionMeta).toEqual(expectedMeta('MEMORY legacy-1'))
  })
})
