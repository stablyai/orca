import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionGoneRun } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { antigravitySessionSlotDir } from '../sessions/antigravity-session-store'
import { findAntigravityTranscriptSource } from './antigravity-transcript-source-discovery'

const files = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => files.userData
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: discovery reads only sessionId.
const chat = { sessionId: 'chat-1' } as StructuredAgentSessionGoneRun['record']
const conversationId = 'conversation-1'

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'transcript discovery I/O errors',
  () => {
    let logs = ''
    afterEach(async () => {
      await chmod(logs, 0o700).catch(() => undefined)
      await rm(files.userData, { recursive: true, force: true })
    })

    async function setup(): Promise<void> {
      files.userData = await mkdtemp(join(tmpdir(), 'agy-discovery-'))
      logs = join(
        antigravitySessionSlotDir(files.userData, 'chat-1'),
        'brain',
        conversationId,
        '.system_generated',
        'logs'
      )
      await mkdir(logs, { recursive: true })
    }

    it('reports absence as missing, and an unreadable directory as a rejection when asked', async () => {
      await setup()
      const options = { rejectOnIoError: true }
      await expect(
        findAntigravityTranscriptSource(chat, conversationId, AbortSignal.timeout(5000), options)
      ).resolves.toEqual({ kind: 'missing' })

      await chmod(logs, 0o000)
      await expect(
        findAntigravityTranscriptSource(chat, conversationId, AbortSignal.timeout(5000), options)
      ).rejects.toMatchObject({ code: 'EACCES' })
      await expect(
        findAntigravityTranscriptSource(chat, conversationId, AbortSignal.timeout(5000))
      ).resolves.toEqual({ kind: 'missing' })
    })
  }
)
