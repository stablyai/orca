import { afterEach, describe, expect, it, vi } from 'vitest'
import { FOLDER_WORKSPACE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { parseArgs } from '../arguments/args'
import { FOLDER_WORKSPACE_COMMAND_SPECS } from '../specs/folder-workspace'
import {
  attachFolderWorkspaceCreateRecovery,
  createFolderWorkspaceIdempotently,
  readFolderWorkspaceCreateRetryRequestFlag
} from './folder-workspace-create-idempotency'

const REQUEST_ID = '44444444-4444-4444-8444-444444444444'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function client(): RuntimeClient {
  const value = new RuntimeClient('/mock/orca', undefined, null)
  vi.spyOn(value, 'call')
  return value
}

afterEach(() => vi.restoreAllMocks())

const PROJECT_GROUP_SELECTOR_CASES = [
  {
    name: 'a separated group name',
    selector: ['--project-group', 'Team'],
    replay: ['--project-group', 'group-1']
  },
  {
    name: 'an equals-form group name',
    selector: ['--project-group=Team'],
    replay: ['--project-group=group-1']
  },
  {
    name: 'the current group',
    selector: ['--project-group', 'current'],
    replay: ['--project-group', 'group-1']
  },
  {
    name: 'a valueless selector before another flag and a later valid selector',
    selector: ['--project-group', '--name', 'Task', '--project-group', 'Team'],
    replay: ['--project-group', '--name', 'Task', '--project-group', 'group-1']
  },
  {
    name: 'a valueless selector before the command and a later valid selector',
    selector: ['--project-group', 'folder-workspace', 'create', '--project-group', 'Team'],
    replay: ['--project-group', 'folder-workspace', 'create', '--project-group', 'group-1']
  },
  {
    name: 'a selector before the command',
    selector: ['--project-group', 'Team', 'folder-workspace', 'create'],
    replay: ['--project-group', 'group-1', 'folder-workspace', 'create']
  }
]

describe('folder workspace create timeout recovery', () => {
  it('attaches replay recovery to a post-dispatch relay failure', async () => {
    const runtime = client()
    vi.mocked(runtime.call).mockRejectedValue(
      new RuntimeRpcFailureError({
        id: 'request-1',
        ok: false,
        error: { code: 'remote_runtime_unavailable', message: 'The relay connection ended.' }
      })
    )

    await expect(
      createFolderWorkspaceIdempotently({
        client: runtime,
        params: { projectGroupId: 'group-1', name: 'task-42' },
        resolvedProjectGroupId: 'group-1'
      })
    ).rejects.toMatchObject({
      data: expect.objectContaining({
        folderWorkspaceCreateOutcome: 'unknown',
        recovery: expect.objectContaining({ replayOnly: true })
      })
    })
  })

  it.each([
    [
      'local socket trust refusal',
      new RuntimeClientError('runtime_unavailable', 'Untrusted socket.', { requestSent: false })
    ],
    [
      'relay setup refusal',
      new RuntimeClientError('remote_runtime_unavailable', 'Host setup refused.', {
        requestSent: false
      })
    ]
  ])('does not attach unknown-outcome recovery to a %s', (_name, error) => {
    expect(
      attachFolderWorkspaceCreateRecovery(error, {
        requestId: REQUEST_ID,
        resolvedProjectGroupId: 'group-1',
        rawArgs: ['folder-workspace', 'create', '--project-group', 'group-1']
      })
    ).toBe(error)
  })

  it.each(PROJECT_GROUP_SELECTOR_CASES)(
    'binds recovery to the resolved ID after an ambiguous timeout using $name',
    async ({ selector, replay: replaySelector }) => {
      const runtime = client()
      vi.mocked(runtime.call).mockRejectedValue(
        new RuntimeClientError('runtime_timeout', 'Timed out waiting for the runtime.')
      )
      const args = {
        client: runtime,
        params: { projectGroupId: 'group-1', name: 'task-42' },
        resolvedProjectGroupId: 'group-1',
        rawArgs: ['folder-workspace', 'create', ...selector, '--json']
      }

      let requestId: string | undefined
      try {
        await createFolderWorkspaceIdempotently(args)
      } catch (error) {
        expect(error).toBeInstanceOf(RuntimeClientError)
        if (error instanceof RuntimeClientError) {
          if (!isRecord(error.data)) {
            throw new Error('Expected structured timeout recovery data')
          }
          const errorData = error.data
          requestId = typeof errorData.requestId === 'string' ? errorData.requestId : undefined
          expect(errorData).toMatchObject({
            folderWorkspaceCreateOutcome: 'unknown',
            retrySafe: true,
            recovery: { disposition: 'outcome_unknown', replayOnly: true }
          })
          expect(errorData.recovery).toMatchObject({
            retryCommand: expect.arrayContaining([...replaySelector, '--retry-request', requestId])
          })
        }
      }
      expect(requestId).toEqual(expect.any(String))
      expect(vi.mocked(runtime.call).mock.calls[0]?.[1]).toMatchObject({
        projectGroupId: 'group-1',
        name: 'task-42',
        clientMutationId: requestId
      })

      vi.mocked(runtime.call).mockResolvedValue({
        id: 'request-2',
        ok: true,
        _meta: { runtimeId: 'mock-host' },
        result: { folderWorkspace: { id: 'folder-1' } }
      })
      const retryFlags = new Map<string, string | boolean>([['retry-request', requestId!]])
      const replay = await createFolderWorkspaceIdempotently({
        ...args,
        retryRequestId: readFolderWorkspaceCreateRetryRequestFlag(retryFlags)
      })
      const retryCall = vi.mocked(runtime.call).mock.calls[1]
      expect(retryCall?.[1]).toMatchObject({
        projectGroupId: 'group-1',
        name: 'task-42',
        clientMutationId: requestId,
        clientMutationReplayOnly: true
      })
      const selection = retryCall?.[2]?.requestSelection
      expect(
        selection?.paramsForStatus?.({
          capabilities: [FOLDER_WORKSPACE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY]
        })
      ).toEqual(retryCall?.[1])
      selection?.onDispatch?.()
      expect(replay.result.folderWorkspace.id).toBe('folder-1')
    }
  )

  it.each([
    {
      name: 'a valueless repeated retry option before a flag',
      args: [
        'folder-workspace',
        'create',
        '--retry-request',
        '--name',
        'Task',
        '--project-group',
        'Team',
        '--retry-request',
        REQUEST_ID
      ],
      expected: ['--name', 'Task', '--project-group', 'group-1', '--retry-request', REQUEST_ID]
    },
    {
      name: 'a retry option before an argument terminator',
      args: ['folder-workspace', 'create', '--project-group', 'Team', '--'],
      expected: ['--project-group', 'group-1', '--retry-request', REQUEST_ID, '--']
    }
  ])('builds a valid replay command for $name', async ({ args, expected }) => {
    const runtime = client()
    vi.mocked(runtime.call).mockRejectedValue(
      new RuntimeClientError('runtime_timeout', 'Timed out waiting for the runtime.')
    )
    try {
      await createFolderWorkspaceIdempotently({
        client: runtime,
        params: { projectGroupId: 'group-1' },
        resolvedProjectGroupId: 'group-1',
        rawArgs: args
      })
    } catch (error) {
      expect(error).toBeInstanceOf(RuntimeClientError)
      if (error instanceof RuntimeClientError && isRecord(error.data)) {
        const requestId = error.data.requestId
        expect(requestId).toEqual(expect.any(String))
        const recovery = error.data.recovery
        if (isRecord(recovery) && Array.isArray(recovery.retryCommand)) {
          const retryCommand = recovery.retryCommand
          expect(retryCommand.slice(-expected.length)).toEqual(
            expected.map((argument) => (argument === REQUEST_ID ? requestId : argument))
          )
          const parsed = parseArgs(
            retryCommand.slice(1),
            [['folder-workspace', 'create']],
            FOLDER_WORKSPACE_COMMAND_SPECS
          )
          expect(parsed.commandPath).toEqual(['folder-workspace', 'create'])
          expect(parsed.flags.get('project-group')).toBe('group-1')
          expect(parsed.flags.get('retry-request')).toBe(requestId)
        } else {
          throw new Error('Expected a retry command')
        }
      }
    }
  })

  it('refuses a retry before sending when the host lacks replay-only support', async () => {
    const runtime = client()
    vi.mocked(runtime.call).mockImplementation(async (_method, _params, options) => {
      options?.requestSelection?.paramsForStatus({ capabilities: [] })
      throw new Error('request should not dispatch')
    })
    const retryRequestId = REQUEST_ID
    await expect(
      createFolderWorkspaceIdempotently({
        client: runtime,
        params: { projectGroupId: 'group-1' },
        resolvedProjectGroupId: 'group-1',
        retryRequestId
      })
    ).rejects.toThrow('cannot enforce replay-only folder workspace create retries')
    expect(runtime.call).toHaveBeenCalledTimes(1)
  })
})
