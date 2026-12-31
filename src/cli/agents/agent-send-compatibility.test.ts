import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'
import { REPEATED_FLAG_SEPARATOR } from '../arguments/args'
import { attachMutationRecovery } from '../runtime/connection/client-error-recovery'
import { RuntimeClientError } from '../runtime/connection/types'
import { buildRuntimeRequestEnvelope } from '../runtime/connection/runtime-request-envelope'
import { AGENT_SEND_WAIT_HANDLERS } from './agent-send-wait'

const SESSION = '3540ecf3-47c3-4876-b825-81bf5d6b3595'
const ID = `orca_session_id:${SESSION}`

function acceptingHost(environmentSelector: string) {
  const call = vi.fn(async () => ({
    id: 'rpc-1',
    ok: true,
    result: {
      status: 'accepted',
      receipt: {
        v: 1,
        kind: 'chat',
        orcaSessionId: SESSION,
        requestId: '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e',
        delivery: 'admitted_queued',
        chat: {
          sessionId: SESSION,
          operationId: '1-abcd',
          fingerprint: 'fp',
          epoch: 'e1',
          fence: 1
        }
      }
    }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only call and environmentSelector
  return { call, client: { call, environmentSelector } as never }
}

it('a retried send carries the replay-only contract; a fresh one carries none', () => {
  expect(
    buildRuntimeRequestEnvelope('agent.send', { orchestrationReplayOnly: true }, 'request', {})
      .orchestrationContractVersion
  ).toBe(ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION)
  expect(
    buildRuntimeRequestEnvelope('agent.send', undefined, 'request', {}).orchestrationContractVersion
  ).toBeUndefined()
})

it('never echoes --pairing-code secrets in follow-up output, while preserving --environment local', async () => {
  const secret = 'pair-secret-token-xyz'
  const lines: string[] = []
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(' '))
  })
  const { client } = acceptingHost('ambient-remote')

  await AGENT_SEND_WAIT_HANDLERS['agent send']!({
    flags: new Map<string, string | boolean>([
      ['id', ID],
      ['text', 'hi'],
      ['now', true],
      ['pairing-code', secret]
    ]),
    client,
    cwd: '/',
    json: false
  })
  expect(lines.join('\n')).not.toContain(secret)
  expect(lines.join('\n')).toContain('queued to steer its current turn')
  expect(lines.join('\n')).toContain('pass the same --pairing-code')

  lines.length = 0
  await AGENT_SEND_WAIT_HANDLERS['agent send']!({
    flags: new Map<string, string | boolean>([
      ['id', ID],
      ['text', 'hi'],
      ['environment', 'local']
    ]),
    client,
    cwd: '/',
    json: false
  })
  expect(lines.join('\n')).toContain('--environment "local"')
  vi.restoreAllMocks()
})

it('asks for a replay only when this or the first send may have reached the host', async () => {
  const requestId = '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e'
  const outcome = async (sent: boolean, replay = false) => {
    const thrown = attachMutationRecovery(
      new RuntimeClientError('runtime_timeout', 'Timed out.', sent ? {} : { requestSent: false }),
      requestId
    )
    const error = await AGENT_SEND_WAIT_HANDLERS['agent send']!({
      flags: new Map([
        ['id', ID],
        ['text', 'hi'],
        ...(replay ? ([['retry-request', requestId]] as const) : [])
      ]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only call and environmentSelector.
      client: { call: () => Promise.reject(thrown), environmentSelector: 'srv' } as never,
      cwd: '/',
      json: false
    }).catch((failure: unknown) => failure)
    return error === thrown ? 'unchanged' : 'replay advice'
  }

  expect(await outcome(false)).toBe('unchanged')
  expect(await outcome(true)).toBe('replay advice')
  expect(await outcome(false, true)).toBe('replay advice')
})

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

it('refuses --image on older hosts lacking agent.send.images.v1 before uploading or sending', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agent-send-compat-'))
  const img = join(dir, 'shot.png')
  writeFileSync(img, PNG_HEADER)
  const calls: string[] = []
  const client = {
    environmentSelector: 'older-srv',
    call: vi.fn(async (method: string) => {
      calls.push(method)
      return { id: 'rpc-1', ok: true, result: { capabilities: ['agent-session.attachments.v1'] } }
    })
  }
  try {
    await expect(
      AGENT_SEND_WAIT_HANDLERS['agent send']!({
        flags: new Map<string, string | boolean>([
          ['id', ID],
          ['text', 'look'],
          ['image', img]
        ]),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads call and environmentSelector.
        client: client as never,
        cwd: dir,
        json: false
      })
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(calls).toEqual(['status.get'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('replays --retry-request with --image without reading or uploading the image files', async () => {
  const requestId = '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e'
  const { call, client } = acceptingHost('srv')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await AGENT_SEND_WAIT_HANDLERS['agent send']!({
      flags: new Map<string, string | boolean>([
        ['id', ID],
        ['text', 'look'],
        ['image', `/nonexistent/a.png${REPEATED_FLAG_SEPARATOR}/nonexistent/b.png`],
        ['retry-request', requestId]
      ]),
      client,
      cwd: '/',
      json: false
    })
    expect(call).toHaveBeenCalledTimes(1)
    expect(call).toHaveBeenCalledWith(
      'agent.send',
      { id: ID, text: 'look' },
      { orchestrationRequestId: requestId, orchestrationReplayOnly: true }
    )
  } finally {
    vi.restoreAllMocks()
  }
})

it('guards paired/reconnected agent.send via requestSelection and fixes mismatched image extensions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agent-send-sel-'))
  const img = join(dir, 'photo.jpg')
  writeFileSync(img, PNG_HEADER)
  let uploadName = ''
  let sendSelection: { paramsForStatus: (raw: unknown) => unknown } | undefined
  const client = {
    environmentSelector: 'remote-srv',
    call: vi.fn(
      async (
        method: string,
        params: Record<string, unknown>,
        options?: { requestSelection?: { paramsForStatus: (raw: unknown) => unknown } }
      ) => {
        if (method === 'status.get') {
          return {
            id: 'rpc-1',
            ok: true,
            result: {
              runtimeId: 'rt-1',
              capabilities: ['agent.send.images.v1', 'agent-session.attachments.v1']
            }
          }
        }
        if (method === 'agentSessionAttachment.uploadStart') {
          uploadName = String(params.name)
          return { id: 'rpc-2', ok: true, result: { uploadId: 'u-1' } }
        }
        if (method === 'agentSessionAttachment.uploadAppend') {
          return { id: 'rpc-3', ok: true, result: { ok: true } }
        }
        if (method === 'agentSessionAttachment.uploadCommit') {
          return { id: 'rpc-4', ok: true, result: { path: '/store/u-1/photo.jpg.png' } }
        }
        sendSelection = options?.requestSelection
        return {
          id: 'rpc-5',
          ok: true,
          result: {
            status: 'accepted',
            receipt: {
              v: 1,
              kind: 'chat',
              orcaSessionId: SESSION,
              requestId: 'req-1',
              delivery: 'admitted_submitted',
              chat: {
                sessionId: SESSION,
                operationId: 'op-1',
                fingerprint: 'fp',
                epoch: 'ep-1',
                fence: 1,
                commandFingerprint: 'cfp'
              }
            }
          }
        }
      }
    )
  }
  vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await AGENT_SEND_WAIT_HANDLERS['agent send']!({
      flags: new Map<string, string | boolean>([
        ['id', ID],
        ['text', 'look'],
        ['image', img]
      ]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads call and environmentSelector.
      client: client as never,
      cwd: dir,
      json: false
    })
    expect(uploadName).toBe('photo.jpg.png')
    expect(sendSelection).toBeDefined()
    expect(() =>
      sendSelection!.paramsForStatus({
        runtimeId: 'rt-1',
        capabilities: ['agent-session.attachments.v1']
      })
    ).toThrow(/doesn't support sending images/)
    let mismatchError: unknown
    try {
      sendSelection!.paramsForStatus({
        runtimeId: 'rt-2',
        capabilities: ['agent.send.images.v1', 'agent-session.attachments.v1']
      })
    } catch (error) {
      mismatchError = error
    }
    expect(mismatchError).toMatchObject({
      code: 'runtime_unavailable',
      data: { requestSent: false, effectsApplied: false }
    })
    expect(() =>
      sendSelection!.paramsForStatus({
        capabilities: ['agent.send.images.v1', 'agent-session.attachments.v1']
      })
    ).toThrow(/restarted before the message was sent/)
  } finally {
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  }
})
