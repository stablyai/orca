import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { formatNativeChatFileReference } from '#shared/native-chat/input/composer/agent-image-paste'
import SyncDatabase from '../../sqlite/sync-database'
import type * as AttachmentClaims from '../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import {
  claimAgentSessionAttachmentsInTransaction,
  ensureAgentSessionAttachmentClaimTables
} from '../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import {
  agentSessionAttachmentStoreRoot,
  withoutAgentSessionAttachmentUploads
} from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import {
  withoutExpiredAttachmentReferences,
  withoutExpiredAttachmentReferencesInText
} from './bot-chat-attachment-references'
import { ownerChatLines, type TidyUpChat } from './bot-memory-tidy-up'
import { prepareTidyUpFormat, tidyUpFormat } from './bot-memory-tidy-up-format'

const { checkHook } = vi.hoisted(
  (): { checkHook: { wrap: null | ((run: () => Promise<boolean>) => Promise<boolean>) } } => ({
    checkHook: {
      wrap: null
    }
  })
)
vi.mock(
  '../../native-chat/agent-session-attachments/agent-session-attachment-claims',
  async (load) => {
    const actual = await load<typeof AttachmentClaims>()
    return {
      ...actual,
      isAgentSessionAttachmentUploadStored: (root: string, uploadId: string) => {
        const run = () => actual.isAgentSessionAttachmentUploadStored(root, uploadId)
        return checkHook.wrap ? checkHook.wrap(run) : run()
      }
    }
  }
)

const SWEPT = '8d7c2b10-4f3a-4e2c-9b61-2a5c6d7e8f90'
const KEPT = '1c7f2d2f-8c2a-4d7e-9f3b-2a1c5d6e7f80'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

// A space in the state directory, like macOS's "Application Support".
function store(): { stateDirectory: string; root: string } {
  const stateDirectory = mkdtempSync(join(tmpdir(), 'tidy up state '))
  dirs.push(stateDirectory)
  const root = agentSessionAttachmentStoreRoot(stateDirectory)
  mkdirSync(join(root, KEPT), { recursive: true })
  writeFileSync(join(root, KEPT, 'logo.png'), 'png')
  return { stateDirectory, root }
}

const textBody = (role: 'user' | 'assistant', text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role,
  blocks: [{ type: 'text', text }]
})

const message = (
  role: 'user' | 'assistant',
  text: string,
  index: number
): AgentJournalRenderItem => ({
  itemId: `i-${index}`,
  revision: 1,
  body: textBody(role, text),
  sequence: index,
  observedAt: 10,
  turnScope: { kind: 'turn', turnItemId: 'turn-1' }
})

const turnRecord: AgentJournalRenderItem = {
  itemId: 'turn-1',
  revision: 1,
  body: { kind: 'turn', turnId: 'prov-1', state: 'completed', userItemId: 'i-0' },
  sequence: -1,
  observedAt: 10,
  turnScope: { kind: 'thread' }
}

describe('withoutAgentSessionAttachmentUploads', () => {
  const root = '/Users/me/Library/Application Support/orca/agent-session-attachments'

  it('cuts only the swept reference, keeping earlier paths on the line and every other character', () => {
    const text = `Compare /x and ~/x with @"${root}/${SWEPT}/release notes.txt", then ${root}/${KEPT}/logo.png.  Done`
    expect(withoutAgentSessionAttachmentUploads(root, text, new Set([SWEPT]), 'darwin')).toBe(
      `Compare /x and ~/x with @"release notes.txt", then ${root}/${KEPT}/logo.png.  Done`
    )
  })

  it('leaves a path under another root, and text naming no upload, exactly as it was', () => {
    const text = `/tmp/agent-session-attachments/${SWEPT}/a.txt and the agent-session-attachments folder`
    expect(withoutAgentSessionAttachmentUploads(root, text, new Set([SWEPT]), 'darwin')).toBe(text)
  })

  it('matches a Windows root with either separator', () => {
    const windows = 'C:\\Users\\Ann Smith\\AppData\\Roaming\\orca\\agent-session-attachments'
    const text = `See ~/x then C:/Users/Ann Smith/AppData/Roaming/orca/agent-session-attachments/${SWEPT}/a.png now`
    expect(withoutAgentSessionAttachmentUploads(windows, text, new Set([SWEPT]), 'win32')).toBe(
      'See ~/x then a.png now'
    )
  })
})

describe('a Tidy-up prompt from chats naming a swept upload', () => {
  it.each([false, true])(
    'is claimed as a required send without refusing (ops pilot: %s)',
    async (pilot) => {
      const { stateDirectory, root } = store()
      const chats: TidyUpChat[] = [
        {
          title: 'Release',
          lines: ownerChatLines(
            {
              items: [
                turnRecord,
                message(
                  'user',
                  `Remember /x: ${formatNativeChatFileReference(join(root, SWEPT, 'release notes.txt'))}`,
                  0
                ),
                message('assistant', `Noted; ${join(root, KEPT, 'logo.png')} stays too.`, 1)
              ],
              submissions: []
            },
            0
          )
        }
      ]
      const claim = (text: string) => {
        const db = new SyncDatabase(':memory:')
        ensureAgentSessionAttachmentClaimTables(db)
        try {
          return claimAgentSessionAttachmentsInTransaction(db, {
            stateDirectory,
            sessionId: 'tidy-up',
            body: textBody('user', text),
            required: true,
            now: 0
          })
        } finally {
          db.close()
        }
      }
      const format = (input: readonly TidyUpChat[]) =>
        tidyUpFormat({
          memory: '# Memory\n',
          files: [],
          skills: '',
          chats: input,
          today: '2026-12-03',
          pilot
        }).prompt

      expect(() => claim(format(chats))).toThrow('no longer stored')

      const prompt = format(await withoutExpiredAttachmentReferences(root, chats))
      expect(prompt).toContain('Remember /x: @"release notes.txt"')
      expect(prompt).toContain(join(root, KEPT, 'logo.png'))
      expect([...claim(prompt).referenced]).toEqual([KEPT])

      const skills = `| Skill notes: Uses @"${join(root, SWEPT, 'style.md')}" and ${join(root, KEPT, 'logo.png')}`
      const withSkill = await prepareTidyUpFormat({
        memory: '',
        files: [],
        skills: pilot ? '' : skills,
        chats,
        today: '2026-12-03',
        pilot,
        stripChats: (text) => withoutExpiredAttachmentReferencesInText(root, text)
      })
      expect(withSkill.prompt.includes('| Skill notes: Uses @"style.md" and ')).toBe(!pilot)
      expect([...claim(withSkill.prompt).referenced]).toEqual([KEPT])
    }
  )
})
