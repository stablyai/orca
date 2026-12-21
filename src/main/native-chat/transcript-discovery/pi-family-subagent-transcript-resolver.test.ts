import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { wslHookRelayConnectionId } from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { encodeSubagentTranscriptSessionId } from '../../../shared/agent-session/subagents/pi-family-subagent-transcript'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { SshHostNotServedError } from '../../providers/ssh-host-not-served-error'
import { resolveSessionFilePath } from '../session-file-resolver'
import {
  nativeChatSubagentWslDistro,
  nativeChatTranscriptDistro,
  openNativeChatTranscript
} from './native-chat-open-wake'
import { toSshTranscriptPath } from '../transcript-filesystem/ssh-transcript-path'
import { readNativeChatTranscript } from '../transcript-reader'
import { readNativeChatTranscriptTail } from '../transcript-tail-reader'

describe('pi-family subagent transcript resolution and decoding', () => {
  const tempDirs: string[] = []

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'orca-pi-family-subagent-'))
    tempDirs.push(dir)
    return dir
  }

  function jsonl(records: readonly Record<string, unknown>[]): string {
    return `${records.map((record) => JSON.stringify(record)).join('\n')}\n`
  }

  function makeStatusRow(
    overrides: Partial<AgentStatusIpcPayload> & Pick<AgentStatusIpcPayload, 'connectionId'>
  ): AgentStatusIpcPayload {
    return {
      paneKey: 'tab-1:leaf-1',
      state: 'working',
      prompt: '',
      receivedAt: 1_700_000_000_000,
      stateStartedAt: 1_700_000_000_000,
      ...overrides
    }
  }

  afterEach(async () => {
    vi.restoreAllMocks()
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('resolves and decodes an OMP subagent transcript under the parent stem directory', async () => {
    const ompSessionsDir = await makeTempDir()
    const parentId = '11111111-1111-4111-8111-111111111111'
    const bucketDir = join(ompSessionsDir, '--workspace-orca--')
    const parentStem = `2026-04-01T12-00-00-000Z_${parentId}`
    const stemDir = join(bucketDir, parentStem)
    await mkdir(stemDir, { recursive: true })
    await writeFile(
      join(bucketDir, `${parentStem}.jsonl`),
      `${JSON.stringify({ type: 'session', version: 3, id: parentId, cwd: '/workspace/orca' })}\n`
    )
    const subagentPath = join(stemDir, 'FixP4.jsonl')
    await writeFile(
      subagentPath,
      jsonl([
        {
          type: 'session',
          version: 3,
          id: '22222222-2222-4222-8222-222222222222',
          timestamp: '2026-04-01T12:00:00.000Z',
          cwd: '/workspace/orca'
        },
        {
          type: 'session_init',
          id: 'init-1',
          timestamp: '2026-04-01T12:00:00.100Z'
        },
        {
          type: 'message',
          id: 'u1',
          parentId: null,
          timestamp: '2026-04-01T12:00:01.000Z',
          message: { role: 'user', content: [{ type: 'text', text: 'Fix issue P4' }] }
        },
        {
          type: 'message',
          id: 'a1',
          parentId: 'u1',
          timestamp: '2026-04-01T12:00:02.000Z',
          message: {
            role: 'assistant',
            model: 'claude-sonnet-4-5',
            provider: 'anthropic',
            content: [{ type: 'text', text: 'Running verification' }]
          }
        },
        {
          type: 'message',
          id: 'b1',
          parentId: 'a1',
          timestamp: '2026-04-01T12:00:03.000Z',
          message: {
            role: 'bashExecution',
            command: 'pnpm tc:node',
            output: 'ok\n',
            exitCode: 0
          }
        }
      ])
    )

    const encodedId = encodeSubagentTranscriptSessionId(parentId, 'FixP4')
    expect(await resolveSessionFilePath('omp', encodedId, { ompSessionsDir })).toBe(subagentPath)

    const tail = await readNativeChatTranscriptTail({
      agent: 'omp',
      sessionId: encodedId,
      ompSessionsDir,
      limit: 20
    })
    expect(tail).toEqual({
      messages: [
        {
          id: 'u1',
          role: 'user',
          blocks: [{ type: 'text', text: 'Fix issue P4' }],
          timestamp: 1775044801000,
          source: 'transcript'
        },
        {
          id: 'a1',
          role: 'assistant',
          model: 'claude-sonnet-4-5',
          provider: 'anthropic',
          blocks: [{ type: 'text', text: 'Running verification' }],
          timestamp: 1775044802000,
          source: 'transcript'
        },
        {
          id: 'b1',
          role: 'tool',
          blocks: [
            { type: 'tool-call', name: 'bash', input: 'pnpm tc:node' },
            { type: 'tool-result', output: 'ok\n' }
          ],
          timestamp: 1775044803000,
          source: 'transcript'
        }
      ],
      hasMore: false,
      beforeOffset: expect.any(Number)
    })
  })

  it('resolves the newest Pi pi-subagents run-<n> transcript and decodes Pi entries', async () => {
    const piSessionsDir = await makeTempDir()
    const parentId = '33333333-3333-4333-8333-333333333333'
    const bucketDir = join(piSessionsDir, '--workspace-orca--')
    const parentStem = `2026-04-01T12-05-00-000Z_${parentId}`
    const stemDir = join(bucketDir, parentStem)
    const run0Dir = join(stemDir, 'worker-alpha', 'run-0')
    const run1Dir = join(stemDir, 'worker-alpha', 'run-1')
    const headerMatchedDir = join(stemDir, 'researcher', 'run-0')
    await mkdir(run0Dir, { recursive: true })
    await mkdir(run1Dir, { recursive: true })
    await mkdir(headerMatchedDir, { recursive: true })

    await writeFile(
      join(bucketDir, `${parentStem}.jsonl`),
      `${JSON.stringify({ type: 'session', version: 3, id: parentId, cwd: '/workspace/orca' })}\n`
    )
    await writeFile(
      join(run0Dir, 'session.jsonl'),
      jsonl([
        { type: 'session', version: 3, id: 'stale-run-0', cwd: '/workspace/orca' },
        {
          type: 'message',
          id: 'old-1',
          parentId: null,
          timestamp: '2026-04-01T12:05:01.000Z',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Stale attempt' }] }
        }
      ])
    )

    const newestRunPath = join(run1Dir, 'session.jsonl')
    await writeFile(
      newestRunPath,
      jsonl([
        { type: 'session', version: 3, id: 'worker-alpha', cwd: '/workspace/orca' },
        {
          type: 'message',
          id: 'sys-1',
          parentId: null,
          timestamp: '2026-04-01T12:05:02.000Z',
          message: {
            role: 'system',
            content: [{ type: 'text', text: 'Hidden subagent system prompt' }]
          }
        },
        {
          type: 'message',
          id: 'pu-1',
          parentId: 'sys-1',
          timestamp: '2026-04-01T12:05:03.000Z',
          message: { role: 'user', content: 'Inspect transcript decoder' }
        },
        {
          type: 'branch_summary',
          id: 'bs-1',
          parentId: 'pu-1',
          timestamp: '2026-04-01T12:05:04.000Z',
          summary: 'Checked active branch handling'
        },
        {
          type: 'message',
          id: 'pa-1',
          parentId: 'bs-1',
          timestamp: '2026-04-01T12:05:05.000Z',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Decoder ready' }] }
        }
      ])
    )

    const headerMatchedId = '44444444-4444-4444-8444-444444444444'
    await writeFile(
      join(headerMatchedDir, 'session.jsonl'),
      jsonl([
        {
          type: 'session',
          version: 3,
          id: headerMatchedId,
          cwd: '/workspace/orca'
        },
        {
          type: 'message',
          id: 'hm-1',
          parentId: null,
          timestamp: '2026-04-01T12:06:00.000Z',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Matched header id' }] }
        }
      ])
    )

    const encodedId = encodeSubagentTranscriptSessionId(parentId, 'worker-alpha')
    expect(await resolveSessionFilePath('pi', encodedId, { piSessionsDir })).toBe(newestRunPath)

    const tail = await readNativeChatTranscriptTail({
      agent: 'pi',
      sessionId: encodedId,
      piSessionsDir,
      limit: 20
    })
    expect(tail).toEqual({
      messages: [
        {
          id: 'pu-1',
          role: 'user',
          blocks: [{ type: 'text', text: 'Inspect transcript decoder' }],
          timestamp: 1775045103000,
          source: 'transcript'
        },
        {
          id: 'bs-1',
          role: 'system',
          blocks: [{ type: 'text', text: 'Checked active branch handling' }],
          timestamp: 1775045104000,
          source: 'transcript'
        },
        {
          id: 'pa-1',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Decoder ready' }],
          timestamp: 1775045105000,
          source: 'transcript'
        }
      ],
      hasMore: false,
      beforeOffset: expect.any(Number)
    })

    const headerResult = await readNativeChatTranscript(
      'pi',
      encodeSubagentTranscriptSessionId(parentId, headerMatchedId),
      { piSessionsDir }
    )
    expect(headerResult).toEqual({
      messages: [
        {
          id: 'hm-1',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Matched header id' }],
          timestamp: 1775045160000,
          source: 'transcript'
        }
      ]
    })
  })

  it('rejects traversal subagent IDs even when the target file exists outside stemDir', async () => {
    const ompSessionsDir = await makeTempDir()
    const parentId = '55555555-5555-4555-8555-555555555555'
    const bucketDir = join(ompSessionsDir, '--workspace-orca--')
    const parentStem = `2026-04-01T12-10-00-000Z_${parentId}`
    await mkdir(join(bucketDir, parentStem), { recursive: true })
    await writeFile(
      join(bucketDir, `${parentStem}.jsonl`),
      `${JSON.stringify({ type: 'session', version: 3, id: parentId, cwd: '/workspace/orca' })}\n`
    )
    await writeFile(
      join(ompSessionsDir, 'outside.jsonl'),
      `${JSON.stringify({
        type: 'message',
        id: 'secret-1',
        parentId: null,
        timestamp: '2026-04-01T12:10:01.000Z',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Leaked transcript' }] }
      })}\n`
    )

    const traversalSessionId = encodeSubagentTranscriptSessionId(parentId, '../../outside')
    expect(await resolveSessionFilePath('omp', traversalSessionId, { ompSessionsDir })).toBeNull()
    expect(
      await readNativeChatTranscriptTail({
        agent: 'omp',
        sessionId: traversalSessionId,
        ompSessionsDir,
        limit: 20
      })
    ).toEqual({
      error: 'Transcript unavailable',
      notFound: true
    })

    if (process.platform !== 'win32') {
      await symlink(
        join(ompSessionsDir, 'outside.jsonl'),
        join(bucketDir, parentStem, 'EscapedLink.jsonl')
      )
      const symlinkSessionId = encodeSubagentTranscriptSessionId(parentId, 'EscapedLink')
      expect(await resolveSessionFilePath('omp', symlinkSessionId, { ompSessionsDir })).toBeNull()

      const outsideDir = join(ompSessionsDir, 'outside-stem')
      await mkdir(outsideDir, { recursive: true })
      await writeFile(join(outsideDir, 'EscapedStem.jsonl'), '{"type":"session"}\n')
      const symlinkParentId = '55555555-5555-4555-8555-555555555556'
      const symlinkParentStem = `2026-04-01T12-11-00-000Z_${symlinkParentId}`
      await writeFile(
        join(bucketDir, `${symlinkParentStem}.jsonl`),
        `${JSON.stringify({ type: 'session', version: 3, id: symlinkParentId, cwd: '/workspace/orca' })}\n`
      )
      await symlink(outsideDir, join(bucketDir, symlinkParentStem))
      expect(
        await resolveSessionFilePath(
          'omp',
          encodeSubagentTranscriptSessionId(symlinkParentId, 'EscapedStem'),
          { ompSessionsDir }
        )
      ).toBeNull()
    }
  })

  it('wraps unserved SSH subagent transcripts instead of reading look-alike local files', async () => {
    const ompSessionsDir = await makeTempDir()
    const parentId = '66666666-6666-4666-8666-666666666666'
    const parentStem = `2026-04-01T12-15-00-000Z_${parentId}`
    const parentFile = join(ompSessionsDir, `${parentStem}.jsonl`)
    const localLookAlikeChild = join(ompSessionsDir, parentStem, 'FixP4.jsonl')
    await mkdir(join(ompSessionsDir, parentStem), { recursive: true })
    await writeFile(
      parentFile,
      `${JSON.stringify({ type: 'session', version: 3, id: parentId, cwd: '/workspace/orca' })}\n`
    )
    await writeFile(
      localLookAlikeChild,
      jsonl([
        {
          type: 'message',
          id: 'local-1',
          parentId: null,
          timestamp: '2026-04-01T12:15:01.000Z',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Wrong machine file' }] }
        }
      ])
    )

    vi.spyOn(agentHookServer, 'getProviderSessionSourceRowsForSessionId').mockReturnValue([
      makeStatusRow({
        connectionId: 'ssh:prod-box',
        agentType: 'omp',
        providerSession: {
          key: 'session_id',
          id: parentId,
          transcriptPath: parentFile
        }
      })
    ])

    const encodedId = encodeSubagentTranscriptSessionId(parentId, 'FixP4')
    const opened = openNativeChatTranscript(encodedId, localLookAlikeChild, false)
    expect(opened).toEqual({
      transcriptPath: toSshTranscriptPath('ssh:prod-box', localLookAlikeChild),
      waking: null
    })

    const piRunChild = join(ompSessionsDir, parentStem, 'FixP4', 'run-1', 'session.jsonl')
    expect(openNativeChatTranscript(encodedId, piRunChild, false)).toEqual({
      transcriptPath: toSshTranscriptPath('ssh:prod-box', piRunChild),
      waking: null
    })

    expect(
      openNativeChatTranscript(encodedId, join(ompSessionsDir, 'outside.jsonl'), false)
    ).toEqual({
      transcriptPath: toSshTranscriptPath('ssh:prod-box', localLookAlikeChild),
      waking: null
    })

    // Without host transcriptPath evidence, an SSH row must not mint an arbitrary client-supplied path.
    vi.spyOn(agentHookServer, 'getProviderSessionSourceRowsForSessionId').mockReturnValueOnce([
      makeStatusRow({
        connectionId: 'ssh:prod-box',
        agentType: 'omp',
        providerSession: { key: 'session_id', id: parentId }
      })
    ])
    expect(openNativeChatTranscript(encodedId, '/etc/unattested.jsonl', false)).toEqual({
      transcriptPath: toSshTranscriptPath('ssh:prod-box', '/FixP4.jsonl'),
      waking: null
    })

    const expectedError = new SshHostNotServedError('ssh:prod-box').message
    expect(
      await readNativeChatTranscriptTail({
        agent: 'omp',
        sessionId: encodedId,
        transcriptPath: localLookAlikeChild,
        ompSessionsDir,
        limit: 20
      })
    ).toEqual({ error: expectedError })
  })

  it('restricts attested WSL parent fallback to matching WSL relay rows', async () => {
    const ompSessionsDir = await makeTempDir()
    const parentId = '77777777-7777-4777-8777-777777777777'
    const parentStem = `2026-04-01T12-20-00-000Z_${parentId}`
    const parentFile = join(ompSessionsDir, `${parentStem}.jsonl`)
    const childFile = join(ompSessionsDir, parentStem, 'FixP4.jsonl')
    await mkdir(join(ompSessionsDir, parentStem), { recursive: true })
    await writeFile(
      parentFile,
      `${JSON.stringify({ type: 'session', version: 3, id: parentId, cwd: '/workspace/orca' })}\n`
    )
    await writeFile(
      childFile,
      `${JSON.stringify({ type: 'session', version: 3, id: 'child-1', cwd: '/workspace/orca' })}\n`
    )

    const encodedId = encodeSubagentTranscriptSessionId(parentId, 'FixP4')
    const staleChildHint = join(ompSessionsDir, 'stale-hint', 'FixP4.jsonl')
    const rowsSpy = vi.spyOn(agentHookServer, 'getProviderSessionSourceRowsForSessionId')

    rowsSpy.mockReturnValue([
      makeStatusRow({
        connectionId: null,
        agentType: 'omp',
        providerSession: { key: 'session_id', id: parentId, transcriptPath: parentFile }
      }),
      makeStatusRow({
        connectionId: wslHookRelayConnectionId('Debian'),
        agentType: 'omp',
        providerSession: { key: 'session_id', id: parentId, transcriptPath: parentFile }
      })
    ])
    expect(
      await resolveSessionFilePath('omp', encodedId, {
        transcriptPath: staleChildHint,
        wslDistro: 'Ubuntu',
        ompSessionsDir
      })
    ).toBeNull()

    if (process.platform !== 'win32') {
      rowsSpy.mockReturnValue([
        makeStatusRow({
          connectionId: wslHookRelayConnectionId('Ubuntu'),
          agentType: 'omp',
          providerSession: { key: 'session_id', id: parentId, transcriptPath: parentFile }
        })
      ])
      expect(
        await resolveSessionFilePath('omp', encodedId, {
          transcriptPath: staleChildHint,
          wslDistro: 'Ubuntu',
          ompSessionsDir
        })
      ).toBe(childFile)
    }
  })

  it('bounds empty Pi run-<n> directory probes while checking the newest run first', async () => {
    const piSessionsDir = await makeTempDir()
    const parentId = '88888888-8888-4888-8888-888888888888'
    const bucketDir = join(piSessionsDir, '--workspace-orca--')
    const parentStem = `2026-04-01T12-25-00-000Z_${parentId}`
    const stemDir = join(bucketDir, parentStem)
    await mkdir(stemDir, { recursive: true })
    await writeFile(
      join(bucketDir, `${parentStem}.jsonl`),
      `${JSON.stringify({ type: 'session', version: 3, id: parentId, cwd: '/workspace/orca' })}\n`
    )

    for (let index = 0; index <= 160; index += 1) {
      await mkdir(join(stemDir, 'noisy-agent', `run-${index}`), { recursive: true })
    }
    await writeFile(
      join(stemDir, 'noisy-agent', 'run-0', 'session.jsonl'),
      `${JSON.stringify({ type: 'session', version: 3, id: 'noisy-agent', cwd: '/workspace/orca' })}\n`
    )

    const encodedId = encodeSubagentTranscriptSessionId(parentId, 'noisy-agent')
    expect(await resolveSessionFilePath('pi', encodedId, { piSessionsDir })).toBeNull()

    const newestRunFile = join(stemDir, 'noisy-agent', 'run-160', 'session.jsonl')
    await writeFile(
      newestRunFile,
      `${JSON.stringify({ type: 'session', version: 3, id: 'noisy-agent', cwd: '/workspace/orca' })}\n`
    )
    expect(await resolveSessionFilePath('pi', encodedId, { piSessionsDir })).toBe(newestRunFile)

    // With 161 empty run dirs exhausting the run scan, reserved probes still reach flat and direct fallbacks.
    await rm(newestRunFile)
    const flatFallback = join(stemDir, 'noisy-agent.jsonl')
    await writeFile(
      flatFallback,
      `${JSON.stringify({ type: 'session', version: 3, id: 'noisy-agent', cwd: '/workspace/orca' })}\n`
    )
    expect(await resolveSessionFilePath('pi', encodedId, { piSessionsDir })).toBe(flatFallback)

    const directFallback = join(stemDir, 'noisy-agent', 'session.jsonl')
    await writeFile(
      directFallback,
      `${JSON.stringify({ type: 'session', version: 3, id: 'noisy-agent', cwd: '/workspace/orca' })}\n`
    )
    expect(await resolveSessionFilePath('pi', encodedId, { piSessionsDir })).toBe(directFallback)
  })

  it('treats a directory hint ending in .jsonl as a miss and falls back to the parent stem', async () => {
    const ompSessionsDir = await makeTempDir()
    const parentId = '99999999-9999-4999-8999-999999999999'
    const parentStem = `2026-04-01T12-30-00-000Z_${parentId}`
    const dirHint = join(ompSessionsDir, 'not-a-file.jsonl')
    const childFile = join(ompSessionsDir, parentStem, 'FixP4.jsonl')
    await mkdir(dirHint, { recursive: true })
    await mkdir(join(ompSessionsDir, parentStem), { recursive: true })
    await writeFile(
      join(ompSessionsDir, `${parentStem}.jsonl`),
      `${JSON.stringify({ type: 'session', version: 3, id: parentId, cwd: '/workspace/orca' })}\n`
    )
    await writeFile(
      childFile,
      `${JSON.stringify({ type: 'session', version: 3, id: 'child-1', cwd: '/workspace/orca' })}\n`
    )

    const encodedId = encodeSubagentTranscriptSessionId(parentId, 'FixP4')
    expect(
      await resolveSessionFilePath('omp', encodedId, { transcriptPath: dirHint, ompSessionsDir })
    ).toBe(childFile)
  })

  it('forwards attested WSL distro for subagent opens and never wakes WSL for SSH subagent routes', () => {
    const parentId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const encodedId = encodeSubagentTranscriptSessionId(parentId, 'FixP4')
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    try {
      const wslRow = makeStatusRow({
        connectionId: wslHookRelayConnectionId('Ubuntu'),
        agentType: 'pi',
        providerSession: {
          key: 'session_id',
          id: parentId,
          transcriptPath: '/home/dev/.pi/agent/sessions/parent.jsonl'
        }
      })
      const sshRow = makeStatusRow({
        connectionId: 'ssh:prod-box',
        agentType: 'pi',
        providerSession: {
          key: 'session_id',
          id: parentId,
          transcriptPath: '/srv/pi/parent.jsonl'
        }
      })

      // SSH path must not wake an unrelated WSL relay row sharing parentId.
      expect(
        nativeChatTranscriptDistro(
          [wslRow, sshRow],
          parentId,
          toSshTranscriptPath('ssh:prod-box', '/srv/pi/parent/FixP4.jsonl')
        )
      ).toBeNull()

      const rowsSpy = vi.spyOn(agentHookServer, 'getProviderSessionSourceRowsForSessionId')
      rowsSpy.mockReturnValue([wslRow, sshRow])
      expect(openNativeChatTranscript(encodedId, '/srv/pi/parent/FixP4.jsonl', true)).toEqual({
        transcriptPath: toSshTranscriptPath('ssh:prod-box', '/srv/pi/parent/FixP4.jsonl'),
        waking: null
      })

      // WSL subagent open without wake still carries wslDistro for desktop read/subscribe fallback.
      rowsSpy.mockReturnValue([wslRow])
      expect(
        openNativeChatTranscript(encodedId, '/home/dev/.pi/agent/sessions/stale.jsonl', false)
      ).toEqual({
        transcriptPath: '/home/dev/.pi/agent/sessions/stale.jsonl',
        wslDistro: 'Ubuntu',
        waking: null
      })

      // Host-local Windows paths must not wake or pin a shared-parentId WSL relay row.
      const localHostRow = makeStatusRow({
        connectionId: null,
        agentType: 'pi',
        providerSession: {
          key: 'session_id',
          id: parentId,
          transcriptPath: 'C:\\sessions\\parent.jsonl'
        }
      })
      const wslDebianRow = makeStatusRow({
        connectionId: wslHookRelayConnectionId('Debian'),
        agentType: 'pi',
        providerSession: {
          key: 'session_id',
          id: parentId,
          transcriptPath: '/home/other/.pi/agent/sessions/parent.jsonl'
        }
      })
      expect(
        nativeChatTranscriptDistro([wslRow, localHostRow], parentId, 'C:\\sessions\\parent.jsonl')
      ).toBeNull()
      expect(
        nativeChatTranscriptDistro([wslRow, localHostRow], parentId, '/C:/sessions/parent.jsonl')
      ).toBeNull()
      expect(
        nativeChatTranscriptDistro(
          [wslRow, localHostRow],
          parentId,
          '\\\\fileserver\\share\\parent.jsonl'
        )
      ).toBeNull()

      rowsSpy.mockReturnValue([wslRow, localHostRow])
      expect(
        openNativeChatTranscript(encodedId, 'C:\\sessions\\parent\\FixP4.jsonl', true)
      ).toEqual({
        transcriptPath: 'C:\\sessions\\parent\\FixP4.jsonl',
        waking: null
      })
      expect(
        openNativeChatTranscript(encodedId, '\\\\fileserver\\share\\parent\\FixP4.jsonl', true)
      ).toEqual({
        transcriptPath: '\\\\fileserver\\share\\parent\\FixP4.jsonl',
        waking: null
      })

      // WSL UNC paths (including extended-length UNC) and POSIX guest paths still resolve to their distro.
      expect(
        nativeChatSubagentWslDistro(
          [localHostRow],
          encodedId,
          '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\dev\\parent\\FixP4.jsonl'
        )
      ).toBe('Ubuntu')
      expect(
        nativeChatSubagentWslDistro(
          [wslDebianRow, wslRow],
          encodedId,
          '/home/dev/.pi/agent/sessions/parent/FixP4.jsonl'
        )
      ).toBe('Ubuntu')
      expect(
        nativeChatSubagentWslDistro(
          [localHostRow, wslRow],
          encodedId,
          '/home/dev/.pi/agent/sessions/stale.jsonl'
        )
      ).toBe('Ubuntu')

      // Missing hint prefers an explicit owner row and avoids pinning WSL when host-local shares parentId.
      expect(nativeChatSubagentWslDistro([wslRow], encodedId, undefined)).toBe('Ubuntu')
      expect(
        nativeChatSubagentWslDistro([wslRow, localHostRow], encodedId, undefined)
      ).toBeUndefined()
      expect(
        nativeChatSubagentWslDistro(
          [
            wslRow,
            {
              ...localHostRow,
              subagents: [{ id: 'FixP4', state: 'working', startedAt: 1 }]
            }
          ],
          encodedId,
          undefined
        )
      ).toBeUndefined()
      expect(
        nativeChatSubagentWslDistro(
          [
            localHostRow,
            {
              ...wslRow,
              subagents: [{ id: 'FixP4', state: 'working', startedAt: 1 }]
            }
          ],
          encodedId,
          undefined
        )
      ).toBe('Ubuntu')
    } finally {
      platformSpy.mockRestore()
    }
  })

  it('prefers explicit child evidence over stem containment when rows share a parent path', () => {
    const parentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const encodedId = encodeSubagentTranscriptSessionId(parentId, 'FixP4')
    const sharedParent = '/home/dev/.pi/agent/sessions/parent.jsonl'
    const sharedChild = '/home/dev/.pi/agent/sessions/parent/FixP4.jsonl'
    const rowFor = (
      connectionId: string,
      parentPath: string,
      childPath?: string | null
    ): AgentStatusIpcPayload =>
      makeStatusRow({
        connectionId,
        agentType: 'pi',
        providerSession: { key: 'session_id', id: parentId, transcriptPath: parentPath },
        ...(childPath !== undefined
          ? {
              subagents: [
                {
                  id: 'FixP4',
                  state: 'working',
                  startedAt: 1,
                  ...(childPath ? { transcriptPath: childPath } : {})
                }
              ]
            }
          : {})
      })
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    try {
      const debianStem = rowFor(wslHookRelayConnectionId('Debian'), sharedParent)
      const debianOwner = rowFor(wslHookRelayConnectionId('Debian'), sharedParent, null)
      const debianOtherStemOwner = rowFor(
        wslHookRelayConnectionId('Debian'),
        '/home/other/.pi/agent/sessions/parent.jsonl',
        null
      )
      const ubuntuStem = rowFor(wslHookRelayConnectionId('Ubuntu'), sharedParent)
      const ubuntuOwner = rowFor(wslHookRelayConnectionId('Ubuntu'), sharedParent, null)
      const ubuntuExact = rowFor(wslHookRelayConnectionId('Ubuntu'), sharedParent, sharedChild)

      expect(nativeChatSubagentWslDistro([debianStem, ubuntuExact], encodedId, sharedChild)).toBe(
        'Ubuntu'
      )
      expect(nativeChatSubagentWslDistro([debianOwner, ubuntuExact], encodedId, sharedChild)).toBe(
        'Ubuntu'
      )
      expect(nativeChatSubagentWslDistro([debianStem, ubuntuOwner], encodedId, sharedChild)).toBe(
        'Ubuntu'
      )
      expect(
        nativeChatSubagentWslDistro([debianOtherStemOwner, ubuntuStem], encodedId, sharedChild)
      ).toBe('Ubuntu')

      const sshBoxA = rowFor('ssh:box-a', sharedParent)
      const sshBoxBExact = rowFor('ssh:box-b', sharedParent, sharedChild)
      const rowsSpy = vi.spyOn(agentHookServer, 'getProviderSessionSourceRowsForSessionId')
      rowsSpy.mockReturnValue([sshBoxA, sshBoxBExact])
      expect(openNativeChatTranscript(encodedId, sharedChild, false)).toEqual({
        transcriptPath: toSshTranscriptPath('ssh:box-b', sharedChild),
        waking: null
      })
      expect(openNativeChatTranscript(encodedId, undefined, false)).toEqual({
        transcriptPath: toSshTranscriptPath('ssh:box-b', sharedChild),
        waking: null
      })

      rowsSpy.mockReturnValue([sshBoxA, ubuntuExact])
      expect(openNativeChatTranscript(encodedId, sharedChild, false)).toEqual({
        transcriptPath: sharedChild,
        wslDistro: 'Ubuntu',
        waking: null
      })
    } finally {
      platformSpy.mockRestore()
    }
  })
})
