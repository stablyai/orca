// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  cleanupCreateMessageFixture,
  created,
  createParams,
  deferred,
  mocks,
  resetCreateMessageFixture,
  submission
} from './structured-agent-session-launch-create-message.test-fixture'
import { startStructuredAgentLaunch } from './structured-agent-session-launch'
import { useNativeChatProvisionalLaunch } from '@/components/native-chat/host-access/use-native-chat-provisional-launch'
import { useNativeChatStructuredComposerTransport } from '@/components/native-chat/composer/submit/use-native-chat-structured-composer-transport'
import { dispatchNativeChatStructuredComposerText } from '@/components/native-chat/composer/submit/native-chat-structured-composer-dispatch'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import {
  addRestoredNativeChatDraftImages,
  clearRestoredNativeChatPaths
} from '@/components/native-chat/drafts/native-chat-staged-upload-queue'
import { SendParams } from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'

vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  ensureRuntimeEnvironmentCompatible: async () => null
}))

let restore: () => void
beforeEach(() => {
  restore = resetCreateMessageFixture()
  mocks.exactSupport.mockResolvedValue(true)
})
afterEach(() => {
  cleanup()
  cleanupCreateMessageFixture(restore)
})

const images = [{ id: 'chip', path: '/client/image.png' }]
const skills = [{ name: 'paint', path: '/skills/paint/SKILL.md' }]

function composer(remote: boolean) {
  const worktreeId = 'workspace-1'
  const launch = startStructuredAgentLaunch(worktreeId, 'claude', {
    requestId: '4b3a4373-27be-4296-b483-222d86fe985a',
    executionHostId: remote ? 'runtime:host' : 'local',
    ...(remote ? { hostSeedOptions: { model: 'sonnet' } } : {})
  })
  const { sessionId } = launch
  const { result, unmount } = renderHook(() => {
    const provisional = useNativeChatProvisionalLaunch(worktreeId, sessionId)
    return useNativeChatStructuredComposerTransport({
      ...provisional,
      worktreeId,
      props: {
        sessionId,
        tabId: 'tab',
        agent: 'claude',
        isVisible: true,
        target: remote ? { kind: 'environment', environmentId: 'host' } : { kind: 'local' }
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: provisional sends never invoke the live controller, only its idle queue and options are needed.
      controller: { queuedMessages: {}, optionSnapshot: [] } as unknown as Parameters<
        typeof useNativeChatStructuredComposerTransport
      >[0]['controller'],
      forks: { fork: undefined, sideChat: undefined },
      reveal: { revealLatest: vi.fn(), captureRevealLatest: vi.fn() },
      onError: vi.fn(),
      optionPickerRequest: null,
      setOptionPickerRequest: vi.fn()
    })
  })
  return { launch, transport: result.current, unmount }
}

it('reserves an image-only opening message once and reports a busy slot on a second send', async () => {
  const create = deferred<unknown>()
  mocks.call.mockReturnValue(create.promise)
  const { launch, transport, unmount } = composer(false)
  expect(transport.send('', images)).toBe(true)
  const busy = await dispatchNativeChatStructuredComposerText(
    { ...transport, sendOut: true },
    'next',
    images
  )
  expect(busy.accepted).toBe(false)
  expect(busy.error).toBeTruthy()
  expect(busy.error).not.toBe(transport.sessionPendingNotice)
  unmount()
  await vi.waitFor(() =>
    expect(createParams().firstMessage?.body.blocks).toEqual([
      { type: 'image-ref', path: '/client/image.png' }
    ])
  )
  create.resolve(created())
  await launch.launchResult
})

it('keeps restored remote paths out of startup and sends prepared images with skills once after create', async () => {
  const create = deferred<unknown>()
  const messages: unknown[] = []
  mocks.call.mockImplementation(async (_, method, params) => {
    if (method === 'agentSession.create') {
      return create.promise
    }
    const send = SendParams.parse(params)
    messages.push(send.body)
    return {
      ok: true,
      value: {
        clientMessageId: send.envelope.clientOperationId,
        submission: submission(send.envelope.clientOperationId)
      }
    }
  })
  const { launch, transport, unmount } = composer(true)
  const scope = structuredAgentSessionDraftScopeKey(launch.sessionId)
  addRestoredNativeChatDraftImages(scope, ['/client/old.png'])
  const outcomes: string[] = []
  const send = () =>
    transport.send('$paint', images, {
      skills,
      prepareAttachments: async ({ text }) => ({
        text,
        attachments: [{ path: '/host/image.png', previewUri: '/host/image.png' }]
      }),
      onSettled: (outcome) => outcomes.push(outcome)
    })
  expect(send()).toBe(false)
  clearRestoredNativeChatPaths(scope)
  expect(send()).toBe(true)
  unmount()
  await vi.waitFor(() => expect(createParams().firstMessage).toBeUndefined())
  expect(messages).toEqual([])
  create.resolve(created())
  await launch.launchResult
  await vi.waitFor(() => expect(outcomes).toEqual(['recorded']))
  expect(messages).toEqual([
    {
      kind: 'message',
      role: 'user',
      blocks: [
        { type: 'text', text: '$paint' },
        { type: 'image-ref', path: '/host/image.png' }
      ],
      skills
    }
  ])
})
