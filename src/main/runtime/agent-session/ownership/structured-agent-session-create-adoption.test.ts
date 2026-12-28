import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as jsonlReader from '../../../ai-vault/parsing/session-scanner-jsonl-reader'
import * as transcriptFs from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { PI_RPC_AGENT } from '../../../pi/rpc-agent-definition'
import { PI_TRANSCRIPT_IMPORT } from '../../../pi/transcripts/pi-transcript-import'
import { agentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { resolveStructuredAgentSessionAdoptionForCreate } from './structured-agent-session-create-adoption'

const tempRoots: string[] = []
const originalPiAgentDir = process.env.PI_CODING_AGENT_DIR

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  if (originalPiAgentDir === undefined) {
    delete process.env.PI_CODING_AGENT_DIR
  } else {
    process.env.PI_CODING_AGENT_DIR = originalPiAgentDir
  }
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function setupPiTranscript(sessionId: string, lines: string[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-pi-adopt-')))
  tempRoots.push(root)
  const piAgentDir = join(root, '.pi', 'agent')
  const sessionsDir = join(piAgentDir, 'sessions', '--workspace--')
  const workspaceDir = join(root, 'workspace')
  mkdirSync(sessionsDir, { recursive: true })
  mkdirSync(workspaceDir, { recursive: true })
  process.env.PI_CODING_AGENT_DIR = piAgentDir
  const filePath = join(sessionsDir, `2026-12-28T00-00-00-000Z_${sessionId}.jsonl`)
  writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8')
  return {
    piAgentDir,
    workspaceDir,
    filePath,
    adopt: () =>
      resolveStructuredAgentSessionAdoptionForCreate({
        settings: {},
        agent: 'pi',
        transcriptImport: PI_TRANSCRIPT_IMPORT,
        providerSessionId: sessionId,
        selectedAccountHome: agentSessionAccountHome(PI_RPC_AGENT, piAgentDir),
        launchEnv: process.env,
        workspaceCwd: workspaceDir
      })
  }
}

describe('resolveStructuredAgentSessionAdoptionForCreate (pi)', () => {
  it('resolves the session_info name and ignores placeholder titles on empty transcripts', async () => {
    const namedId = '11111111-1111-4111-8111-111111111111'
    const named = setupPiTranscript(namedId, [
      JSON.stringify({
        type: 'session',
        version: 3,
        id: namedId,
        timestamp: '2026-12-28T00:00:00.000Z',
        cwd: ''
      })
    ])
    writeFileSync(
      named.filePath,
      `${[
        JSON.stringify({
          type: 'session',
          version: 3,
          id: namedId,
          timestamp: '2026-12-28T00:00:00.000Z',
          cwd: named.workspaceDir
        }),
        JSON.stringify({
          type: 'session_info',
          id: 'si-1',
          parentId: null,
          timestamp: '2026-12-28T00:01:00.000Z',
          name: 'Release Triage'
        })
      ].join('\n')}\n`,
      'utf8'
    )
    expect((await named.adopt()).conversationName).toBe('Release Triage')

    const emptyId = '22222222-2222-4222-8222-222222222222'
    const empty = setupPiTranscript(emptyId, [])
    writeFileSync(
      empty.filePath,
      `${JSON.stringify({
        type: 'session',
        version: 3,
        id: emptyId,
        timestamp: '2026-12-28T00:00:00.000Z',
        cwd: empty.workspaceDir
      })}\n`,
      'utf8'
    )
    expect((await empty.adopt()).conversationName).toBeUndefined()
  })

  it('bounds a stalled Pi title read at the deadline, aborts its signal, and swallows late rejection', async () => {
    const sessionId = '33333333-3333-4333-8333-333333333333'
    const fixture = setupPiTranscript(sessionId, [])
    writeFileSync(
      fixture.filePath,
      `${JSON.stringify({
        type: 'session',
        version: 3,
        id: sessionId,
        timestamp: '2026-12-28T00:00:00.000Z',
        cwd: fixture.workspaceDir
      })}\n`,
      'utf8'
    )

    let capturedSignal: AbortSignal | undefined
    let rejectStalledRead!: (error: Error) => void
    let notifyReadStarted!: () => void
    const readStarted = new Promise<void>((resolve) => {
      notifyReadStarted = resolve
    })
    vi.spyOn(jsonlReader, 'consumeCompleteJsonlLines').mockImplementation((args) => {
      capturedSignal = args.signal
      notifyReadStarted()
      return new Promise((_, reject) => {
        rejectStalledRead = reject
      })
    })

    vi.useFakeTimers()
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const adoptionPromise = fixture.adopt()
      await readStarted
      expect(capturedSignal?.aborted).toBe(false)

      await vi.advanceTimersByTimeAsync(2_000)
      const adopted = await adoptionPromise
      expect(adopted.conversationName).toBeUndefined()
      expect(capturedSignal?.aborted).toBe(true)

      // Late settlement from an abandoned stalled read must not surface as an unhandled rejection.
      rejectStalledRead(new Error('late filesystem failure'))
      await Promise.resolve()
      await Promise.resolve()
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('skips OMP artifact directory listing when an admitted Pi transcript contains OMP markers', async () => {
    const sessionId = '44444444-4444-4444-8444-444444444444'
    const fixture = setupPiTranscript(sessionId, [])
    writeFileSync(
      fixture.filePath,
      `${[
        JSON.stringify({
          type: 'session',
          version: 3,
          id: sessionId,
          timestamp: '2026-12-28T00:00:00.000Z',
          cwd: fixture.workspaceDir
        }),
        JSON.stringify({
          type: 'title',
          v: 1,
          title: 'OMP Marker Session',
          updatedAt: '2026-12-28T00:01:00.000Z'
        })
      ].join('\n')}\n`,
      'utf8'
    )
    const readdirSpy = vi.spyOn(transcriptFs, 'wslGatedReaddir')
    const adopted = await fixture.adopt()
    expect(adopted.conversationName).toBeUndefined()
    const derivedArtifactDir = fixture.filePath.replace(/\.jsonl$/, '')
    expect(readdirSpy.mock.calls.map(([dir]) => dir)).not.toContain(derivedArtifactDir)
  })
})
