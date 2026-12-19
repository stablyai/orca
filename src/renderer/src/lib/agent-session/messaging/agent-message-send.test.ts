import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { prepareStructuredNoteImages } from './agent-message-send'

const REMOTE_RUNTIME = { kind: 'environment', environmentId: 'env-1' } as const
const RUNTIME_OWNER = {
  kind: 'runtime-session',
  environmentId: 'env-1',
  sessionId: 'sess-1',
  pairingRevision: 1
} as const
const UPLOAD_TARGET = {
  environmentId: 'env-1',
  sessionId: 'sess-1',
  expectedEnvironmentPairingRevision: 1,
  expectedEnvironmentRuntimeId: 'rt-1'
} as const

describe('prepareStructuredNoteImages', () => {
  it('falls back to text-only with an explanatory note when upload preparation or transfer rejects', async () => {
    const prompt = 'Review /tmp/shot-1.png'

    const prepareRejected = await prepareStructuredNoteImages(
      {
        prompt,
        imagePaths: ['/tmp/shot-1.png'],
        sourceHostId: LOCAL_EXECUTION_HOST_ID,
        sessionId: 'sess-1',
        runtime: REMOTE_RUNTIME
      },
      {
        resolveOwner: () => RUNTIME_OWNER,
        prepareUpload: async () => {
          throw new Error('status.get timed out')
        }
      }
    )

    expect(prepareRejected).toEqual({
      ok: true,
      prompt: [
        'Review /tmp/shot-1.png',
        '',
        'Note: Screenshots could not be attached and their local paths above are not accessible from this host:',
        '- /tmp/shot-1.png (status.get timed out)'
      ].join('\n'),
      attachments: []
    })

    const uploadRejected = await prepareStructuredNoteImages(
      {
        prompt,
        imagePaths: ['/tmp/shot-1.png'],
        sourceHostId: LOCAL_EXECUTION_HOST_ID,
        sessionId: 'sess-1',
        runtime: REMOTE_RUNTIME
      },
      {
        resolveOwner: () => RUNTIME_OWNER,
        prepareUpload: async () => ({ ok: true, target: UPLOAD_TARGET }),
        uploadPaths: async () => {
          throw new Error('IPC channel closed')
        }
      }
    )

    expect(uploadRejected).toEqual({
      ok: true,
      prompt: [
        'Review /tmp/shot-1.png',
        '',
        'Note: Screenshots could not be attached and their local paths above are not accessible from this host:',
        '- /tmp/shot-1.png (IPC channel closed)'
      ].join('\n'),
      attachments: []
    })
  })

  it('preserves attachment upload rewriting when uploads succeed', async () => {
    const result = await prepareStructuredNoteImages(
      {
        prompt: 'Review /tmp/shot-1.png',
        imagePaths: ['/tmp/shot-1.png'],
        sourceHostId: LOCAL_EXECUTION_HOST_ID,
        sessionId: 'sess-1',
        runtime: REMOTE_RUNTIME
      },
      {
        resolveOwner: () => RUNTIME_OWNER,
        prepareUpload: async () => ({ ok: true, target: UPLOAD_TARGET }),
        uploadPaths: async () => ({
          uploaded: [{ sourcePath: '/tmp/shot-1.png', path: '/remote/shot-1.png' }],
          skipped: [],
          failed: []
        })
      }
    )

    expect(result).toEqual({
      ok: true,
      prompt: 'Review /remote/shot-1.png',
      attachments: [{ path: '/remote/shot-1.png', previewUri: '' }]
    })
  })
})
