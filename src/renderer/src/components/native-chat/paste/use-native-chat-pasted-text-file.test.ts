// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeEnvironmentStatus
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { WslHostConnectionState } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { NativeChatAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import type { NativeChatComposerInput } from '../composer/editor/native-chat-composer-input'
import { promptTextContent } from '../composer/editor/native-chat-prompt-document-text'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../drafts/native-chat-draft-reset'
import { nativeChatPastedTextAdmission } from './native-chat-composer-pasted-text-references'
import { useNativeChatPastedTextFile } from './use-native-chat-pasted-text-file'

const SCOPE = 'agent-session:chat'
const DIRECT = 'host'
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'desk-pc',
  hostEnvironmentId: 'wsl:ubuntu'
})
const LONG_PASTE = 'x'.repeat(32 * 1024)

const initialStore = useAppStore.getState()

beforeEach(() => {
  // Only the paste's own wake may start a host here, never one inferred from a gesture.
  vi.stubGlobal('navigator', { userActivation: { isActive: false } })
})

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
  useAppStore.setState(initialStore, true)
  setRelayedWslHosts([])
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

const runtimeStatus = (runtimeId: string): RuntimeStatus => ({
  runtimeId,
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  capabilities: ['agent-session.attachments.v1']
})

/** Saves only for the runtime it runs; asleep, only a status read tagged as a wake starts it. */
function stubHost(running: string | null): void {
  const asleep = running === null
  let runtimeId = running
  vi.stubGlobal('api', {
    runtimeEnvironments: {
      call: async ({ method, wake }: { method: string; wake?: boolean }) => {
        if (method !== 'status.get' || !asleep || !wake) {
          return { id: method, ok: false, error: { code: 'runtime_unavailable', message: 'down' } }
        }
        runtimeId = 'runtime-after'
        return { id: method, ok: true, result: runtimeStatus(runtimeId), _meta: { runtimeId } }
      }
    },
    ui: {
      savePastedTextAsFile: async ({
        agentSessionAttachment: target
      }: Parameters<typeof window.api.ui.savePastedTextAsFile>[0]) => {
        if (target && target.expectedEnvironmentRuntimeId !== runtimeId) {
          throw new Error('Runtime environment identity changed')
        }
        return target ? `/${runtimeId}/paste.txt` : '/local/paste.txt'
      }
    }
  })
}

/** The chat last heard from `runtime-before`. */
function publishHost(environmentId: string, entry: RuntimeEnvironmentStatus): void {
  replaceRuntimeEnvironmentRevisions([{ id: environmentId, createdAt: 1 }])
  useAppStore.setState({ runtimeStatusByEnvironmentId: new Map([[environmentId, entry]]) })
}

function publishDirectHost(wslState?: WslHostConnectionState, wsl = true): string {
  publishHost(
    DIRECT,
    runtimeEnvironmentStatusFromSnapshot({
      environmentId: DIRECT,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      verification: 'unavailable',
      transport: 'disconnected',
      status: runtimeStatus('runtime-before')
    })
  )
  const environment: PublicKnownRuntimeEnvironment = {
    id: DIRECT,
    name: 'Ubuntu',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: 'runtime-before',
    endpoints: [],
    preferredEndpointId: 'ws',
    ...(wsl
      ? { orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2 } }
      : {})
  }
  useAppStore.setState({
    runtimeEnvironments: [environment],
    wslHostStatuses: wslState
      ? { [DIRECT]: { environmentId: DIRECT, distro: 'Ubuntu', state: wslState, detail: null } }
      : {}
  })
  return DIRECT
}

function publishRelayedHost(idle: boolean): string {
  // A relayed host's entry never has a snapshot, and keeps its last answer while it sleeps.
  publishHost(RELAYED, { status: runtimeStatus('runtime-before'), checkedAt: 1 })
  setRelayedWslHosts([
    {
      environmentId: RELAYED,
      pairedEnvironmentId: 'desk-pc',
      pairedName: 'Desk PC',
      label: 'Ubuntu',
      distro: 'Ubuntu',
      relay: 'ready',
      ...(idle ? { idle } : {})
    }
  ])
  return RELAYED
}

/** The files the draft keeps once the paste settles; a paste that was not saved leaves none. */
async function pasteLongText(environmentId: string | null): Promise<string[]> {
  const owner: NativeChatAttachmentOwner =
    environmentId === null
      ? { kind: 'local' }
      : { kind: 'runtime-session', environmentId, pairingRevision: 1, sessionId: 'chat' }
  const input: NativeChatComposerInput = {
    value: '',
    selectionStart: 0,
    selectionEnd: 0,
    disabled: false,
    focus: () => {},
    select: () => {},
    setSelectionRange: () => {},
    stagePastedText: (token) =>
      updateNativeChatComposerDraft(
        SCOPE,
        { text: token, document: promptTextContent(token) },
        'immediate'
      )
  }
  const { result } = renderHook(() =>
    useNativeChatPastedTextFile({
      scopeKey: SCOPE,
      scopeEditor: () => input,
      resolveAttachmentOwner: () => owner,
      insertTypedText: () => false,
      setNotice: () => {}
    })
  )
  act(() => void result.current(LONG_PASTE))
  await vi.waitFor(() => expect(nativeChatPastedTextAdmission(SCOPE)).not.toBe('saving'))
  return Object.values(readNativeChatComposerDraft(SCOPE).pastedTextFiles ?? {})
}

it.each([
  ['this computer', () => publishDirectHost('idle')],
  ['a paired computer', () => publishRelayedHost(true)]
])('keeps a long paste to a WSL host shown as idle on %s', async (_where, publish) => {
  stubHost(null)

  expect(await pasteLongText(publish())).toEqual(['/runtime-after/paste.txt'])
})

// Every status read fails here, so a paste that made one would be lost.
it.each([
  ['a ready WSL host', () => publishDirectHost('ready')],
  ['a connecting WSL host', () => publishDirectHost('connecting')],
  ['a reconnecting WSL host', () => publishDirectHost('reconnecting')],
  ['an unverifiable WSL host', () => publishDirectHost('unverifiable')],
  ['a failed WSL host', () => publishDirectHost('failed')],
  ['a closed WSL host', () => publishDirectHost('closed')],
  ['a WSL host whose distro stopped', () => publishDirectHost('distro-stopped')],
  ['a WSL host with no state yet', () => publishDirectHost()],
  ['a relayed WSL host that is awake', () => publishRelayedHost(false)],
  ['a paired host that is not WSL', () => publishDirectHost(undefined, false)]
])('uploads a long paste to %s without a status read', async (_host, publish) => {
  stubHost('runtime-before')

  expect(await pasteLongText(publish())).toEqual(['/runtime-before/paste.txt'])
})

it('saves a long paste in a local chat on this computer', async () => {
  stubHost(null)

  expect(await pasteLongText(null)).toEqual(['/local/paste.txt'])
})
