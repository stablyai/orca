import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AGY_CONVERSATION_BACKEND } from '../../antigravity/agy-conversation-backend'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import { resolveAntigravitySessionSlot } from '../../antigravity/antigravity-session-store'
import { noteAcpForkVersion, readAcpForkSupport } from '../capabilities/acp-fork-support'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { copyAcpConversation } from './acp-conversation-copy'

const dirs: string[] = []

afterEach(async () => {
  noteAcpForkVersion('antigravity', null)
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('copyAcpConversation with conversationBackend', () => {
  it('authenticates override launches, carries resumeCursor, cleans its private temp folder, and discards aborted child slots', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-acp-copy-'))
    dirs.push(root)
    const userHome = join(root, 'home')
    const geminiDir = join(userHome, '.gemini')
    const dataDirectory = join(root, 'data')
    const parentConv = '11111111-6007-4ca0-8b42-e3223c31ac7b'
    const childConv = '22222222-6007-4ca0-8b42-e3223c31ac7b'
    await mkdir(join(geminiDir, 'antigravity-cli', 'conversations'), { recursive: true })
    await writeFile(
      join(geminiDir, 'antigravity-cli', 'conversations', `${parentConv}.db`),
      'parent-sqlite'
    )

    const mcpServers = [{ name: 'orca_tools', command: 'node', args: [], env: [] }]
    const antigravityChatAuth = { method: 'gemini-api-key' as const }
    const sourceCursor = AGY_CONVERSATION_BACKEND.record(
      { mcpServers, antigravityChatAuth },
      {
        models: {
          currentModelId: 'gemini-4-carbon-medium',
          availableModels: [{ modelId: 'gemini-4-carbon-medium', name: 'Carbon Medium' }]
        }
      }
    )
    const spec = {
      ...ANTIGRAVITY_LAUNCH_SPEC,
      minimumVersions: undefined,
      account: { ...ANTIGRAVITY_LAUNCH_SPEC.account, prepare: undefined }
    }
    const launch: AcpStructuredLaunch = {
      spec,
      antigravityChatAuth,
      command: join(userHome, 'agy'),
      prefixArgs: [],
      args: ['acp'],
      cwd: root,
      env: {
        HOME: userHome,
        USERPROFILE: userHome,
        GEMINI_API_KEY: 'test-key',
        TEMP: root,
        TMP: root,
        TMPDIR: root
      },
      envToDelete: [],
      fullAccess: false,
      mcpServers,
      resume: null
    }

    const childSlot = resolveAntigravitySessionSlot(dataDirectory, 'chat-child', geminiDir).slotDir
    const rpcOrder: string[] = []
    let childTempDir = ''
    const copied = await copyAcpConversation(
      {
        spec,
        dataDirectory,
        readLaunch: async () => launch,
        connect: (processLaunch, connOptions) => {
          childTempDir = processLaunch.env?.TEMP ?? ''
          const child = new FakeAcpChild(processLaunch, connOptions)
          child.agent.on('initialize', (frame) => {
            rpcOrder.push('initialize')
            child.agent.reply(frame, {
              protocolVersion: 1,
              agentCapabilities: { sessionCapabilities: { fork: {} } },
              authMethods: [{ id: 'gemini-api-key', name: 'Gemini API key' }]
            })
          })
          child.agent.on('authenticate', (frame) => {
            rpcOrder.push('authenticate')
            child.agent.reply(frame, {})
          })
          child.agent.on('session/fork', (frame) => {
            rpcOrder.push('session/fork')
            void writeFile(
              join(childSlot, 'conversations', `${childConv}.db`),
              'child-sqlite'
            ).then(() => child.agent.reply(frame, { sessionId: childConv }))
          })
          return child
        }
      },
      {
        identity: {
          sessionId: 'chat-parent',
          workspaceId: 'w1',
          hostId: 'local',
          agent: 'antigravity',
          providerHandle: {
            transport: 'acp',
            agent: 'antigravity',
            nativeId: parentConv,
            resumeCursor: sourceCursor
          }
        },
        targetSessionId: 'chat-child',
        providerSessionId: parentConv,
        accountHome: { variable: 'GEMINI_HOME', path: geminiDir }
      },
      { track: () => {} }
    )

    expect(rpcOrder).toEqual(['initialize', 'authenticate', 'session/fork'])
    expect(copied.sessionId).toBe(childConv)
    expect(copied.resumeCursor).toBe(sourceCursor)
    expect(
      AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(copied.resumeCursor, {
        mcpServers,
        antigravityChatAuth
      })
    ).toBeUndefined()
    expect(
      AGY_CONVERSATION_BACKEND.offeredResumeModel?.(copied.resumeCursor, {
        models: {
          currentModelId: 'gemini-4-neon-high',
          availableModels: [
            { modelId: 'gemini-4-neon-high', name: 'Neon High' },
            { modelId: 'gemini-4-carbon-medium', name: 'Carbon Medium' }
          ]
        }
      })
    ).toBe('gemini-4-carbon-medium')
    expect(childTempDir).not.toBe(root)
    await expect(lstat(childTempDir)).rejects.toThrow()
    expect((await lstat(join(childSlot, 'conversations', `${childConv}.db`))).isFile()).toBe(true)

    await copied.discard?.()
    await expect(lstat(childSlot)).rejects.toThrow()
  })

  it('keeps adopted external cursorless forks additive while sealing non-adopted cursorless forks against MCP bypass', () => {
    const mcpServers = [{ name: 'orca_tools', command: 'node', args: [], env: [] }]
    const adoptedForkCursor = AGY_CONVERSATION_BACKEND.copyCursor?.(undefined, {}, true)
    expect(adoptedForkCursor).toBeUndefined()
    expect(
      AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(adoptedForkCursor, {
        adopted: true,
        mcpServers
      })
    ).toBeUndefined()

    const legacyOrcaForkCursor = AGY_CONVERSATION_BACKEND.copyCursor?.(undefined, {}, false)
    expect(legacyOrcaForkCursor).toBe('{"v":1,"auth":"agy-login"}')
    // Even though native fork attaches the child handle with `origin: 'adopted'`, a fork of a
    // non-adopted cursorless Orca chat must still fail closed when MCP servers are present.
    expect(
      AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(legacyOrcaForkCursor, {
        adopted: true,
        mcpServers
      })
    ).toBe('mcp-servers-changed')
    expect(
      AGY_CONVERSATION_BACKEND.replacementReasonBeforeResume?.(legacyOrcaForkCursor, {
        adopted: true,
        hostMcpConfigAbsent: true
      })
    ).toBeUndefined()
  })

  it('defers caching unsupported fork observation until the copy child exit is proven', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-acp-copy-unstopped-'))
    dirs.push(root)
    const userHome = join(root, 'home')
    const geminiDir = join(userHome, '.gemini')
    const dataDirectory = join(root, 'data')
    const parentConv = '11111111-6007-4ca0-8b42-e3223c31ac7b'
    await mkdir(join(geminiDir, 'antigravity-cli', 'conversations'), { recursive: true })
    await writeFile(
      join(geminiDir, 'antigravity-cli', 'conversations', `${parentConv}.db`),
      'parent-sqlite'
    )

    const spec = {
      ...ANTIGRAVITY_LAUNCH_SPEC,
      minimumVersions: undefined,
      account: { ...ANTIGRAVITY_LAUNCH_SPEC.account, prepare: undefined }
    }
    const launch: AcpStructuredLaunch = {
      spec,
      command: join(userHome, 'agy'),
      prefixArgs: [],
      args: ['acp'],
      cwd: root,
      env: {
        HOME: userHome,
        USERPROFILE: userHome,
        TEMP: root,
        TMP: root,
        TMPDIR: root
      },
      envToDelete: [],
      fullAccess: false,
      mcpServers: [],
      resume: null
    }

    let lingeringChild: FakeAcpChild | null = null
    await expect(
      copyAcpConversation(
        {
          spec,
          dataDirectory,
          readLaunch: async () => launch,
          connect: (processLaunch, connOptions) => {
            const child = new FakeAcpChild(processLaunch, connOptions)
            lingeringChild = child
            child.proveClose = async () => false
            child.agent.on('initialize', (frame) => {
              child.agent.reply(frame, {
                protocolVersion: 1,
                agentInfo: { name: 'Antigravity ACP Server', version: '1.5.0' },
                agentCapabilities: {}
              })
            })
            return child
          }
        },
        {
          identity: {
            sessionId: 'chat-parent',
            workspaceId: 'w1',
            hostId: 'local',
            agent: 'antigravity',
            providerHandle: {
              transport: 'acp',
              agent: 'antigravity',
              nativeId: parentConv
            }
          },
          targetSessionId: 'chat-child',
          providerSessionId: parentConv,
          accountHome: { variable: 'GEMINI_HOME', path: geminiDir }
        },
        { track: () => {} }
      )
    ).rejects.toThrow('Antigravity could not copy this chat.')

    expect(readAcpForkSupport('antigravity')).toBe('unknown')
    lingeringChild!.exit()
    expect(readAcpForkSupport('antigravity')).toBe('unsupported')
  })
})
