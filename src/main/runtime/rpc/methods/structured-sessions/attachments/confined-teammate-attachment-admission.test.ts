import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentSessionAttachmentStore } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { encodeAgentSessionQuestionAnswers } from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { BotShareCallerScope, RpcCallerScope } from '../../../callers/rpc-caller-scope'
import type { RpcContext } from '../../../core'
import { STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS } from '../conversation/structured-agent-session-prompt-response'
import {
  assertConfinedTeammateAttachmentPaths,
  assertConfinedTeammateImageBlocks,
  collectImageRefAllowlist,
  CONFINED_TEAMMATE_ATTACHMENT_ERROR
} from './confined-teammate-attachment-admission'

const mockReachable = vi.hoisted(() => ({ sessions: new Set<string>(['session-shared']) }))

vi.mock('../../../../../bots/team-share/bot-share-chats', () => ({
  botShareReachesSession: (_runtime: unknown, _scope: unknown, sessionId: string) =>
    mockReachable.sessions.has(sessionId)
}))

const BOT_ID = 'bot-1'
const FOLDER_WORKSPACE_ID = 'folder-home-1'

const MEMBER_SCOPE: BotShareCallerScope = {
  kind: 'bot-share',
  botId: BOT_ID,
  accountId: 'acct-member',
  workspaceTier: true,
  member: true
}

const CHATS_ONLY_SCOPE: BotShareCallerScope = {
  kind: 'bot-share',
  botId: BOT_ID,
  accountId: 'acct-chats-only'
}

const CHAT_ONLY_PHONE_SCOPE: BotShareCallerScope = {
  kind: 'bot-share',
  botId: BOT_ID,
  accountId: 'acct-phone',
  chatOnly: true
}

const FULL_TEAMMATE_SCOPE: BotShareCallerScope = {
  kind: 'bot-share',
  botId: BOT_ID,
  accountId: 'acct-admin',
  workspaceTier: true
}

const OWNER_VIEWING_TEAMMATE_SCOPE: BotShareCallerScope = {
  kind: 'bot-share',
  botId: BOT_ID,
  accountId: 'acct-member',
  workspaceTier: true,
  member: true,
  viewedBy: 'owner'
}

let rootDir: string
let storeDir: string
let homeDir: string
let outsideDir: string
let claimedByUpload: Map<string, string[]>

function makeContext(callerScope: RpcCallerScope, overrides: Partial<RpcContext> = {}): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test context supplies only the runtime fields read by attachment admission and prompt response gating.
  return {
    caller: { kind: 'paired-device', deviceId: 'dev-1' },
    callerScope,
    runtime: {
      parts: {
        bots: {
          records: {
            list: () => [{ id: BOT_ID, folderWorkspaceId: FOLDER_WORKSPACE_ID }]
          }
        },
        commands: {
          resolveRuntimeFileTarget: async () => ({
            executionHostId: 'local',
            worktree: { path: homeDir }
          })
        }
      }
    },
    ...overrides
  } as unknown as RpcContext
}

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'orca-confined-attach-'))
  storeDir = join(rootDir, 'store')
  homeDir = join(rootDir, 'bot-home')
  outsideDir = join(rootDir, 'outside')
  await Promise.all([
    mkdir(storeDir, { recursive: true }),
    mkdir(homeDir, { recursive: true }),
    mkdir(outsideDir, { recursive: true })
  ])
  claimedByUpload = new Map()
  mockReachable.sessions = new Set(['session-shared'])
  const store = new AgentSessionAttachmentStore(storeDir, {
    hasSession: () => true,
    claimingSessions: async (uploadId) => claimedByUpload.get(uploadId) ?? []
  })
  setAgentSessionAttachmentStore(store)
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  setAgentSessionAttachmentStore(null)
  await rm(rootDir, { recursive: true, force: true })
})

describe('confined teammate attachment admission', () => {
  it('blocks outside host paths, nonexistent paths, file:// URLs, UNC paths, and cross-session store paths uniformly', async () => {
    const outsideImage = join(outsideDir, 'desktop-secret.png')
    const missingOutside = join(outsideDir, 'does-not-exist.png')
    await writeFile(outsideImage, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const otherUploadId = '11111111-1111-4111-8111-111111111111'
    const otherUploadDir = join(storeDir, otherUploadId)
    await mkdir(otherUploadDir, { recursive: true })
    const otherSessionImage = join(otherUploadDir, 'private.png')
    await writeFile(otherSessionImage, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    claimedByUpload.set(otherUploadId, ['session-owner-private'])

    for (const scope of [MEMBER_SCOPE, CHATS_ONLY_SCOPE, CHAT_ONLY_PHONE_SCOPE]) {
      const ctx = makeContext(scope)
      for (const badPath of [
        outsideImage,
        missingOutside,
        otherSessionImage,
        homeDir,
        '\\\\attacker.example\\share\\shot.png',
        '\\/attacker.example/share/shot.png',
        '/\\attacker.example/share/shot.png'
      ]) {
        await expect(
          assertConfinedTeammateImageBlocks(ctx, [{ type: 'image-ref', path: badPath }])
        ).rejects.toThrow(CONFINED_TEAMMATE_ATTACHMENT_ERROR)
        await expect(assertConfinedTeammateAttachmentPaths(ctx, [badPath])).rejects.toThrow(
          CONFINED_TEAMMATE_ATTACHMENT_ERROR
        )
      }
      for (const badUrl of [
        'file:///etc/passwd',
        '  FILE:///Users/owner/Desktop/shot.png',
        '\u0000file:///etc/passwd',
        'fi\tle:///etc/passwd'
      ]) {
        await expect(
          assertConfinedTeammateImageBlocks(ctx, [{ type: 'image-ref', url: badUrl }])
        ).rejects.toThrow(CONFINED_TEAMMATE_ATTACHMENT_ERROR)
      }
    }
  })

  it.skipIf(process.platform === 'win32')(
    'blocks symlinks in the managed store and escaping symlinks in bot Home',
    async () => {
      const outsideImage = join(outsideDir, 'desktop-secret.png')
      const homeEscapeLink = join(homeDir, 'escape.png')
      await writeFile(outsideImage, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      await symlink(outsideImage, homeEscapeLink)

      const symlinkUploadId = '22222222-2222-4222-8222-222222222222'
      const symlinkUploadDir = join(storeDir, symlinkUploadId)
      await mkdir(symlinkUploadDir, { recursive: true })
      const storeSymlink = join(symlinkUploadDir, 'link.png')
      await symlink(outsideImage, storeSymlink)

      for (const scope of [MEMBER_SCOPE, CHATS_ONLY_SCOPE, CHAT_ONLY_PHONE_SCOPE]) {
        const ctx = makeContext(scope)
        for (const badPath of [homeEscapeLink, storeSymlink]) {
          await expect(
            assertConfinedTeammateImageBlocks(ctx, [{ type: 'image-ref', path: badPath }])
          ).rejects.toThrow(CONFINED_TEAMMATE_ATTACHMENT_ERROR)
          await expect(assertConfinedTeammateAttachmentPaths(ctx, [badPath])).rejects.toThrow(
            CONFINED_TEAMMATE_ATTACHMENT_ERROR
          )
        }
      }
    }
  )

  it('allows store files for reachable or unclaimed uploads, bot Home files for desktop teammates, and existing queued card paths', async () => {
    const sharedUploadId = '33333333-3333-4333-8333-333333333333'
    await mkdir(join(storeDir, sharedUploadId), { recursive: true })
    const sharedImage = join(storeDir, sharedUploadId, 'upload.png')
    await writeFile(sharedImage, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    claimedByUpload.set(sharedUploadId, ['session-shared'])

    const unclaimedUploadId = '44444444-4444-4444-8444-444444444444'
    await mkdir(join(storeDir, unclaimedUploadId), { recursive: true })
    const unclaimedImage = join(storeDir, unclaimedUploadId, 'post-restart.png')
    await writeFile(unclaimedImage, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const expiredStorePath = join(storeDir, '55555555-5555-4555-8555-555555555555', 'expired.png')
    const homeImage = join(homeDir, 'diagram.png')
    await writeFile(homeImage, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const memberCtx = makeContext(MEMBER_SCOPE)
    await expect(
      assertConfinedTeammateImageBlocks(memberCtx, [
        { type: 'text', text: 'look' },
        { type: 'image-ref', path: sharedImage },
        { type: 'image-ref', path: unclaimedImage },
        { type: 'image-ref', path: expiredStorePath },
        { type: 'image-ref', path: homeImage },
        { type: 'image-ref', url: 'data:image/png;base64,iVBORw0KGgo=' },
        { type: 'image-ref', url: 'https://example.com/pic.png' }
      ])
    ).resolves.toBeUndefined()

    // chatOnly phones do not have bot Home file browsing, so Home paths stay refused while store paths work.
    const phoneCtx = makeContext(CHAT_ONLY_PHONE_SCOPE)
    await expect(
      assertConfinedTeammateImageBlocks(phoneCtx, [{ type: 'image-ref', path: sharedImage }])
    ).resolves.toBeUndefined()
    await expect(
      assertConfinedTeammateImageBlocks(phoneCtx, [{ type: 'image-ref', path: homeImage }])
    ).rejects.toThrow(CONFINED_TEAMMATE_ATTACHMENT_ERROR)

    // Keeping an image already present on a queued card stays allowed during queued edits.
    const existingOutside = join(outsideDir, 'already-on-card.png')
    const allowlist = collectImageRefAllowlist([{ type: 'image-ref', path: existingOutside }])
    await expect(
      assertConfinedTeammateImageBlocks(
        memberCtx,
        [{ type: 'image-ref', path: existingOutside }],
        allowlist
      )
    ).resolves.toBeUndefined()
  })

  it('leaves owner, paired desktop, owner mobile, full-access teammate, and viewedBy owner callers unchanged', async () => {
    const outsideImage = join(outsideDir, 'workspace.png')
    await writeFile(outsideImage, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const scopes: RpcCallerScope[] = [
      { kind: 'owner' },
      { kind: 'runtime-paired', grants: [] },
      { kind: 'mobile' },
      FULL_TEAMMATE_SCOPE,
      OWNER_VIEWING_TEAMMATE_SCOPE
    ]
    for (const scope of scopes) {
      const ctx = makeContext(scope)
      await expect(
        assertConfinedTeammateImageBlocks(ctx, [
          { type: 'image-ref', path: outsideImage },
          { type: 'image-ref', url: `file://${outsideImage}` }
        ])
      ).resolves.toBeUndefined()
    }
  })

  it('rejects outside answers[].attachments in agentSession.respondToQuestion before reaching host prompt handling', async () => {
    const respondToQuestion = STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS.find(
      (method) => method.name === 'agentSession.respondToQuestion'
    )
    if (!respondToQuestion) {
      throw new Error('Missing agentSession.respondToQuestion')
    }
    const respondToPrompt = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test host only exercises respondToQuestion admission before respondToPrompt.
    setStructuredAgentSessionHost({
      reads: { sessionAgent: () => 'codex' },
      mutations: { respondToPrompt }
    } as unknown as StructuredAgentSessionHost)
    const ctx = makeContext(MEMBER_SCOPE, {
      clientKind: 'runtime',
      clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
    })

    await expect(
      respondToQuestion.handler(
        {
          envelope: {
            sessionId: 'session-shared',
            clientOperationId: 'op-1',
            expectedRuntimeFence: 1,
            payloadFingerprint: '0'.repeat(64)
          },
          itemId: 'item-1',
          expectedRevision: 1,
          answers: [
            {
              questionId: 'q1',
              optionIds: ['opt-1'],
              attachments: [join(outsideDir, 'ssh-key-probe')]
            }
          ]
        },
        ctx
      )
    ).rejects.toThrow(CONFINED_TEAMMATE_ATTACHMENT_ERROR)
    await expect(
      respondToQuestion.handler(
        {
          envelope: {
            sessionId: 'session-shared',
            clientOperationId: 'op-2',
            expectedRuntimeFence: 1,
            payloadFingerprint: '0'.repeat(64)
          },
          itemId: 'item-1',
          expectedRevision: 1,
          optionId: encodeAgentSessionQuestionAnswers([
            {
              questionId: 'q1',
              optionIds: [],
              attachments: [join(outsideDir, 'legacy-probe')]
            }
          ])
        },
        ctx
      )
    ).rejects.toThrow(CONFINED_TEAMMATE_ATTACHMENT_ERROR)
    expect(respondToPrompt).not.toHaveBeenCalled()
  })
})
