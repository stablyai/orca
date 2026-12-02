import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { agentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { AgentConversationCopyError } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { sessionIdFromFileName } from '../../ai-vault/parsing/session-scanner-accumulator'
import { PI_RPC_AGENT } from '../rpc-agent-definition'
import { copyPiConversation } from './pi-conversation-copy'
import type { StructuredAgentSessionConversationCopyInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-conversation-copy-input'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function makeTempSession(
  lines: unknown[],
  fileName = '2026-12-01T10-00-00-000Z_11111111-1111-4111-8111-111111111111.jsonl'
) {
  const dir = await mkdtemp(join(tmpdir(), 'orca-pi-copy-'))
  tempDirs.push(dir)
  const sourcePath = join(dir, fileName)
  const content = `${lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}\n`
  await writeFile(sourcePath, content, 'utf8')
  return { dir, sourcePath, content }
}

function makeInput(
  sourcePath: string,
  overrides: Partial<StructuredAgentSessionConversationCopyInput> = {}
): StructuredAgentSessionConversationCopyInput {
  return {
    identity: {
      sessionId: 'orca-chat-1',
      workspaceId: 'ws-1',
      hostId: 'local',
      agent: 'pi',
      providerHandle: { transport: 'jsonl-rpc', agent: 'pi', nativeId: sourcePath }
    },
    providerSessionId: sessionIdFromFileName(sourcePath),
    accountHome: agentSessionAccountHome(PI_RPC_AGENT, '/tmp/unused-pi-home'),
    ...overrides
  }
}

function parseJsonl(content: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = []
  for (const line of content.trim().split('\n')) {
    if (!line) {
      continue
    }
    const parsed = parseJsonObject(line)
    if (!parsed) {
      throw new Error(`Expected JSON object line: ${line}`)
    }
    rows.push(parsed)
  }
  return rows
}

function baseHeader(cwd = '/tmp/project') {
  return {
    type: 'session',
    version: 3,
    id: '11111111-1111-4111-8111-111111111111',
    timestamp: '2026-12-01T10:00:00.000Z',
    cwd
  }
}

describe('copyPiConversation', () => {
  it('cuts a historical live checkpoint using providerTurnId and keeps the source file untouched', async () => {
    const { sourcePath, content: originalContent } = await makeTempSession([
      baseHeader(),
      {
        type: 'message',
        id: 'u1',
        parentId: null,
        timestamp: '2026-12-01T10:00:01.000Z',
        message: { role: 'user', content: 'turn 1' }
      },
      {
        type: 'message',
        id: 'a1',
        parentId: 'u1',
        timestamp: '2026-12-01T10:00:02.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'reply 1' }],
          stopReason: 'stop'
        }
      },
      {
        type: 'message',
        id: 'u2',
        parentId: 'a1',
        timestamp: '2026-12-01T10:00:03.000Z',
        message: { role: 'user', content: 'turn 2' }
      },
      {
        type: 'message',
        id: 'a2',
        parentId: 'u2',
        timestamp: '2026-12-01T10:00:04.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'reply 2' }],
          stopReason: 'stop'
        }
      }
    ])

    const copied = await copyPiConversation(
      makeInput(sourcePath, {
        title: 'Forked Chat\nLine 2',
        checkpoint: {
          selectedItemId:
            'legacy:pi:orca-chat-1:item%3Ap%3Aorca-chat-1%3Amessage%253Agen-1%253A1%253A0%253Aassistant',
          settled: true,
          latest: false,
          turnId: 'a1'
        }
      })
    )

    expect(copied.sessionId).not.toBe('11111111-1111-4111-8111-111111111111')
    expect(copied.filePath).toBeTruthy()
    expect(sessionIdFromFileName(copied.filePath!)).toBe(copied.sessionId)
    expect(await readFile(sourcePath, 'utf8')).toBe(originalContent)

    const entries = parseJsonl(await readFile(copied.filePath!, 'utf8'))
    expect(entries[0]).toMatchObject({
      type: 'session',
      version: 3,
      id: copied.sessionId,
      cwd: '/tmp/project',
      parentSession: sourcePath
    })
    const nonHeader = entries.slice(1)
    expect(nonHeader.map((e) => e.type)).toEqual(['message', 'message', 'session_info'])
    expect(nonHeader.slice(0, 2).map((e) => e.id)).toEqual(['u1', 'a1'])
    expect(nonHeader[2]).toMatchObject({
      type: 'session_info',
      parentId: 'a1',
      name: 'Forked Chat Line 2'
    })
    expect(copied.coverage).toEqual({
      unit: 'pi-entry',
      ids: nonHeader.map((e) => e.id)
    })
  })

  it('expands an imported legacy assistant entry to the end of its containing root turn', async () => {
    const { sourcePath } = await makeTempSession([
      baseHeader(),
      {
        type: 'message',
        id: 'u1',
        parentId: null,
        timestamp: '2026-12-01T10:00:01.000Z',
        message: { role: 'user', content: 'run tool' }
      },
      {
        type: 'message',
        id: 'a1a',
        parentId: 'u1',
        timestamp: '2026-12-01T10:00:02.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'tc1', name: 'bash', arguments: {} }],
          stopReason: 'toolUse'
        }
      },
      {
        type: 'message',
        id: 'tr1',
        parentId: 'a1a',
        timestamp: '2026-12-01T10:00:03.000Z',
        message: { role: 'toolResult', toolCallId: 'tc1', content: [{ type: 'text', text: 'ok' }] }
      },
      {
        type: 'message',
        id: 'a1b',
        parentId: 'tr1',
        timestamp: '2026-12-01T10:00:04.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'done' }],
          stopReason: 'stop'
        }
      },
      {
        type: 'message',
        id: 'u2',
        parentId: 'a1b',
        timestamp: '2026-12-01T10:00:05.000Z',
        message: { role: 'user', content: 'next turn' }
      },
      {
        type: 'message',
        id: 'a2',
        parentId: 'u2',
        timestamp: '2026-12-01T10:00:06.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'next reply' }],
          stopReason: 'stop'
        }
      }
    ])

    const copied = await copyPiConversation(
      makeInput(sourcePath, {
        checkpoint: {
          selectedItemId: `legacy:pi:${sourcePath}:a1a`,
          settled: true,
          latest: false
        }
      })
    )

    const nonHeader = parseJsonl(await readFile(copied.filePath!, 'utf8')).slice(1)
    expect(nonHeader.map((e) => e.id)).toEqual(['u1', 'a1a', 'tr1', 'a1b'])
  })

  it('prunes abandoned branches, re-chains labels, and remaps compaction.firstKeptEntryId', async () => {
    const { sourcePath } = await makeTempSession([
      baseHeader(),
      {
        type: 'message',
        id: 'u1',
        parentId: null,
        timestamp: '2026-12-01T10:00:01.000Z',
        message: { role: 'user', content: 'root' }
      },
      // Abandoned branch
      {
        type: 'message',
        id: 'abandoned',
        parentId: 'u1',
        timestamp: '2026-12-01T10:00:02.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'dead end' }],
          stopReason: 'stop'
        }
      },
      {
        type: 'label',
        id: 'lbl_abandoned',
        parentId: 'abandoned',
        timestamp: '2026-12-01T10:00:02.500Z',
        targetId: 'abandoned',
        label: 'dead'
      },
      // Active branch with label sitting between u1 and a1, targeted by compaction.firstKeptEntryId
      {
        type: 'label',
        id: 'lbl_u1',
        parentId: 'u1',
        timestamp: '2026-12-01T10:00:03.000Z',
        targetId: 'u1',
        label: 'bookmark-1'
      },
      {
        type: 'message',
        id: 'a1',
        parentId: 'lbl_u1',
        timestamp: '2026-12-01T10:00:04.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'kept reply' }],
          stopReason: 'stop'
        }
      },
      {
        type: 'compaction',
        id: 'cmp1',
        parentId: 'a1',
        timestamp: '2026-12-01T10:00:05.000Z',
        summary: 'compact summary',
        firstKeptEntryId: 'lbl_u1',
        tokensBefore: 500
      },
      {
        type: 'message',
        id: 'u2',
        parentId: 'cmp1',
        timestamp: '2026-12-01T10:00:06.000Z',
        message: { role: 'user', content: 'after compact' }
      },
      {
        type: 'message',
        id: 'a2',
        parentId: 'u2',
        timestamp: '2026-12-01T10:00:07.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'final' }],
          stopReason: 'stop'
        }
      }
    ])

    const copied = await copyPiConversation(
      makeInput(sourcePath, {
        checkpoint: {
          selectedItemId:
            'legacy:pi:orca-chat-1:item%3Ap%3Aorca-chat-1%3Amessage%253Agen-1%253A2%253A0%253Aassistant',
          settled: true,
          latest: true,
          turnId: 'a2'
        }
      })
    )

    const nonHeader = parseJsonl(await readFile(copied.filePath!, 'utf8')).slice(1)
    expect(nonHeader.some((e) => e.id === 'abandoned')).toBe(false)
    expect(nonHeader.some((e) => e.targetId === 'abandoned')).toBe(false)
    const a1 = nonHeader.find((e) => e.id === 'a1')
    expect(a1?.parentId).toBe('u1')
    const cmp1 = nonHeader.find((e) => e.id === 'cmp1')
    expect(cmp1?.firstKeptEntryId).toBe('a1')
    const reconstructedLabel = nonHeader.at(-1)
    expect(reconstructedLabel).toMatchObject({
      type: 'label',
      parentId: 'a2',
      targetId: 'u1',
      label: 'bookmark-1',
      timestamp: '2026-12-01T10:00:03.000Z'
    })

    // An imported checkpoint pointing at an abandoned branch must fail closed even when latest is true.
    await expect(
      copyPiConversation(
        makeInput(sourcePath, {
          checkpoint: {
            selectedItemId: `legacy:pi:${sourcePath}:abandoned`,
            settled: true,
            latest: true
          }
        })
      )
    ).rejects.toThrow('active session branch')
  })

  it('migrates legacy v1 linear files, v2 hookMessage roles, and supports v1 #fileIndex checkpoints', async () => {
    const { sourcePath } = await makeTempSession([
      {
        type: 'session',
        version: 1,
        id: '11111111-1111-4111-8111-111111111111',
        timestamp: '2026-12-01T10:00:00.000Z',
        cwd: '/tmp/v1'
      },
      {
        type: 'message',
        timestamp: '2026-12-01T10:00:01.000Z',
        message: { role: 'user', content: 'hi' }
      },
      {
        type: 'message',
        timestamp: '2026-12-01T10:00:02.000Z',
        message: { role: 'hookMessage', content: 'from hook' }
      },
      {
        type: 'compaction',
        timestamp: '2026-12-01T10:00:03.000Z',
        summary: 's',
        firstKeptEntryIndex: 1,
        tokensBefore: 100
      },
      {
        type: 'message',
        timestamp: '2026-12-01T10:00:04.000Z',
        message: { role: 'assistant', content: [{ type: 'text', text: 'yo' }], stopReason: 'stop' }
      },
      {
        type: 'message',
        timestamp: '2026-12-01T10:00:05.000Z',
        message: { role: 'user', content: 'later turn' }
      },
      {
        type: 'message',
        timestamp: '2026-12-01T10:00:06.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'later reply' }],
          stopReason: 'stop'
        }
      }
    ])

    const copied = await copyPiConversation(
      makeInput(sourcePath, {
        checkpoint: {
          selectedItemId: `legacy:pi:${sourcePath}:#4`,
          settled: true,
          latest: false
        }
      })
    )
    const entries = parseJsonl(await readFile(copied.filePath!, 'utf8'))
    expect(entries[0]).toMatchObject({ type: 'session', version: 3 })
    const nonHeader = entries.slice(1)
    expect(nonHeader).toHaveLength(4)
    expect(nonHeader[1]?.message).toMatchObject({ role: 'custom' })
    expect(nonHeader[2]?.firstKeptEntryId).toBe(nonHeader[0]?.id)
    expect('firstKeptEntryIndex' in (nonHeader[2] ?? {})).toBe(false)
    expect(nonHeader[0]?.parentId).toBeNull()
    expect(nonHeader[1]?.parentId).toBe(nonHeader[0]?.id)
  })

  it('falls back to active leaf for pre-upgrade latest live turn and fails closed for non-latest unanchored turns', async () => {
    const { sourcePath } = await makeTempSession([
      baseHeader(),
      {
        type: 'message',
        id: 'u1',
        parentId: null,
        timestamp: '2026-12-01T10:00:01.000Z',
        message: { role: 'user', content: 'one' }
      },
      {
        type: 'message',
        id: 'a1',
        parentId: 'u1',
        timestamp: '2026-12-01T10:00:02.000Z',
        message: { role: 'assistant', content: [{ type: 'text', text: 'r1' }], stopReason: 'stop' }
      },
      {
        type: 'message',
        id: 'u2',
        parentId: 'a1',
        timestamp: '2026-12-01T10:00:03.000Z',
        message: { role: 'user', content: 'two' }
      },
      {
        type: 'message',
        id: 'a2',
        parentId: 'u2',
        timestamp: '2026-12-01T10:00:04.000Z',
        message: { role: 'assistant', content: [{ type: 'text', text: 'r2' }], stopReason: 'stop' }
      }
    ])

    const latestCopy = await copyPiConversation(
      makeInput(sourcePath, {
        checkpoint: {
          selectedItemId:
            'legacy:pi:orca-chat-1:item%3Ap%3Aorca-chat-1%3Amessage%253Aold-gen%253A2%253A0%253Aassistant',
          settled: true,
          latest: true,
          turnId: 'run:old-gen:2'
        }
      })
    )
    const latestIds = parseJsonl(await readFile(latestCopy.filePath!, 'utf8'))
      .slice(1)
      .map((e) => e.id)
    expect(latestIds).toEqual(['u1', 'a1', 'u2', 'a2'])

    await expect(
      copyPiConversation(
        makeInput(sourcePath, {
          checkpoint: {
            selectedItemId:
              'legacy:pi:orca-chat-1:item%3Ap%3Aorca-chat-1%3Amessage%253Aold-gen%253A1%253A0%253Aassistant',
            settled: true,
            latest: false,
            turnId: 'run:old-gen:1'
          }
        })
      )
    ).rejects.toBeInstanceOf(AgentConversationCopyError)
  })

  it('refuses unsettled latest turns when the transcript is mid-turn', async () => {
    const { sourcePath } = await makeTempSession([
      baseHeader(),
      {
        type: 'message',
        id: 'u1',
        parentId: null,
        timestamp: '2026-12-01T10:00:01.000Z',
        message: { role: 'user', content: 'run tool' }
      },
      {
        type: 'message',
        id: 'a1',
        parentId: 'u1',
        timestamp: '2026-12-01T10:00:02.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'tc1', name: 'bash', arguments: {} }],
          stopReason: 'toolUse'
        }
      }
    ])

    await expect(
      copyPiConversation(
        makeInput(sourcePath, {
          checkpoint: {
            selectedItemId:
              'legacy:pi:orca-chat-1:item%3Ap%3Aorca-chat-1%3Amessage%253Agen-1%253A1%253A0%253Aassistant',
            settled: false,
            latest: true,
            turnId: 'a1'
          }
        })
      )
    ).rejects.toBeInstanceOf(AgentConversationCopyError)
  })

  it('rejects unsettled toolUse tails even when followed by metadata, while allowing settled assistant replies followed by metadata', async () => {
    const { sourcePath: unsettledPath } = await makeTempSession([
      baseHeader(),
      {
        type: 'message',
        id: 'u1',
        parentId: null,
        timestamp: '2026-12-01T10:00:01.000Z',
        message: { role: 'user', content: 'run tool' }
      },
      {
        type: 'message',
        id: 'a1',
        parentId: 'u1',
        timestamp: '2026-12-01T10:00:02.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'tc1', name: 'bash', arguments: {} }],
          stopReason: 'toolUse'
        }
      },
      {
        type: 'session_info',
        id: 'info1',
        parentId: 'a1',
        timestamp: '2026-12-01T10:00:03.000Z',
        name: 'Working title'
      }
    ])

    await expect(
      copyPiConversation(
        makeInput(unsettledPath, {
          checkpoint: {
            selectedItemId:
              'legacy:pi:orca-chat-1:item%3Ap%3Aorca-chat-1%3Amessage%253Agen-1%253A1%253A0%253Aassistant',
            settled: false,
            latest: true
          }
        })
      )
    ).rejects.toBeInstanceOf(AgentConversationCopyError)

    const { sourcePath: settledPath } = await makeTempSession([
      baseHeader(),
      {
        type: 'message',
        id: 'u1',
        parentId: null,
        timestamp: '2026-12-01T10:00:01.000Z',
        message: { role: 'user', content: 'say hi' }
      },
      {
        type: 'message',
        id: 'a1',
        parentId: 'u1',
        timestamp: '2026-12-01T10:00:02.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'hi' }],
          stopReason: 'stop'
        }
      },
      {
        type: 'session_info',
        id: 'info1',
        parentId: 'a1',
        timestamp: '2026-12-01T10:00:03.000Z',
        name: 'Finished title'
      }
    ])

    const copied = await copyPiConversation(
      makeInput(settledPath, {
        checkpoint: {
          selectedItemId:
            'legacy:pi:orca-chat-1:item%3Ap%3Aorca-chat-1%3Amessage%253Agen-1%253A1%253A0%253Aassistant',
          settled: false,
          latest: true
        }
      })
    )
    const nonHeader = parseJsonl(await readFile(copied.filePath!, 'utf8')).slice(1)
    expect(nonHeader.map((entry) => entry.id)).toEqual(['u1', 'a1', 'info1'])
  })

  it('rejects missing, empty, or cyclic source transcripts without leaving temp files behind', async () => {
    await expect(
      copyPiConversation(makeInput('/tmp/nonexistent-pi-session-12345.jsonl'))
    ).rejects.toBeInstanceOf(AgentConversationCopyError)

    const { dir: emptyDir, sourcePath: emptyPath } = await makeTempSession([baseHeader()])
    await expect(copyPiConversation(makeInput(emptyPath))).rejects.toBeInstanceOf(
      AgentConversationCopyError
    )
    expect((await readdir(emptyDir)).filter((name) => name.endsWith('.tmp'))).toEqual([])

    const { dir: cycleDir, sourcePath: cyclePath } = await makeTempSession([
      baseHeader(),
      {
        type: 'message',
        id: 'e1',
        parentId: 'e2',
        timestamp: '2026-12-01T10:00:01.000Z',
        message: { role: 'user', content: 'loop' }
      },
      {
        type: 'message',
        id: 'e2',
        parentId: 'e1',
        timestamp: '2026-12-01T10:00:02.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'loop' }],
          stopReason: 'stop'
        }
      }
    ])
    await expect(copyPiConversation(makeInput(cyclePath))).rejects.toBeInstanceOf(
      AgentConversationCopyError
    )
    expect((await readdir(cycleDir)).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  const nodeLibDir = resolve(dirname(process.execPath), '..', 'lib', 'node_modules')
  const piSessionManagerPath = [
    join(nodeLibDir, '@earendil-works', 'pi-coding-agent', 'dist', 'core', 'session-manager.js'),
    join(nodeLibDir, '@mariozechner', 'pi-coding-agent', 'dist', 'core', 'session-manager.js')
  ].find((candidate) => existsSync(candidate))

  it.skipIf(!piSessionManagerPath)(
    'produces a session file that real Pi SessionManager opens and reconstructs cleanly',
    async () => {
      const mod: unknown = await import(pathToFileURL(piSessionManagerPath!).href)
      const sessionManager = asRecord(mod)?.SessionManager
      const openSession =
        (typeof sessionManager === 'function' || typeof sessionManager === 'object') &&
        sessionManager !== null &&
        'open' in sessionManager
          ? sessionManager.open
          : undefined
      expect(typeof openSession).toBe('function')
      if (typeof openSession !== 'function') {
        return
      }
      const { dir, sourcePath } = await makeTempSession([
        baseHeader('/tmp/real-pi-cwd'),
        {
          type: 'message',
          id: 'u1',
          parentId: null,
          timestamp: '2026-12-01T10:00:01.000Z',
          message: { role: 'user', content: 'first prompt' }
        },
        {
          type: 'label',
          id: 'l1',
          parentId: 'u1',
          timestamp: '2026-12-01T10:00:01.500Z',
          targetId: 'u1',
          label: 'checkpoint-1'
        },
        {
          type: 'message',
          id: 'a1',
          parentId: 'l1',
          timestamp: '2026-12-01T10:00:02.000Z',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'first answer' }],
            stopReason: 'stop'
          }
        },
        {
          type: 'message',
          id: 'u2',
          parentId: 'a1',
          timestamp: '2026-12-01T10:00:03.000Z',
          message: { role: 'user', content: 'second prompt' }
        },
        {
          type: 'message',
          id: 'a2',
          parentId: 'u2',
          timestamp: '2026-12-01T10:00:04.000Z',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'second answer' }],
            stopReason: 'stop'
          }
        }
      ])

      const copied = await copyPiConversation(
        makeInput(sourcePath, {
          title: 'Pi Checkpoint Verified',
          checkpoint: {
            selectedItemId:
              'legacy:pi:orca-chat-1:item%3Ap%3Aorca-chat-1%3Amessage%253Agen-1%253A1%253A0%253Aassistant',
            settled: true,
            latest: false,
            turnId: 'a1'
          }
        })
      )

      const opened = asRecord(openSession.call(sessionManager, copied.filePath!, dir))
      expect(typeof opened?.getSessionId).toBe('function')
      expect(typeof opened?.getHeader).toBe('function')
      expect(typeof opened?.getSessionName).toBe('function')
      expect(typeof opened?.buildSessionContext).toBe('function')
      if (
        !opened ||
        typeof opened.getSessionId !== 'function' ||
        typeof opened.getHeader !== 'function' ||
        typeof opened.getSessionName !== 'function' ||
        typeof opened.buildSessionContext !== 'function'
      ) {
        return
      }
      expect(opened.getSessionId()).toBe(copied.sessionId)
      expect(opened.getHeader()).toMatchObject({ version: 3, parentSession: sourcePath })
      expect(opened.getSessionName()).toBe('Pi Checkpoint Verified')
      const ctx = asRecord(opened.buildSessionContext())
      const messages = Array.isArray(ctx?.messages) ? ctx.messages : []
      expect(messages.map((m) => asRecord(m)?.role)).toEqual(['user', 'assistant'])
    }
  )
})
