// QA: every file dropped on a Claude chat on a WSL host reached through a paired machine was refused
// with "Worktree not ready". The chat's attachment owner pinned the host's own pairing revision, and
// a relayed host has none, so the owner was never ready. It now pins the paired machine's.
import { afterEach, describe, expect, it } from 'vitest'
import { toRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { replaceRuntimeEnvironmentRevisions } from '../../../../runtime/rpc/environment-revisions/runtime-environment-revision'
import { getRuntimeEnvironmentRegistration } from '../../../../runtime/rpc/environment-revisions/runtime-environment-revision'
import { resolveNativeChatRuntimeSessionAttachmentOwner } from './native-chat-attachment-owner'
import { nativeChatAttachmentOwnerUnchanged } from './native-chat-resolved-path-ownership'

const relayedId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'q10',
  hostEnvironmentId: 'wsl:orca-qa-bots1'
})

afterEach(() => replaceRuntimeEnvironmentRevisions([]))

describe('a structured chat’s attachment owner on a relayed WSL host', () => {
  it('is ready, pinned to the paired machine’s pairing', () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 4 }])
    const owner = resolveNativeChatRuntimeSessionAttachmentOwner({
      sessionId: 'session-1',
      runtimeEnvironmentId: relayedId
    })
    expect(owner).toEqual({
      kind: 'runtime-session',
      environmentId: relayedId,
      pairingRevision: 4,
      sessionId: 'session-1',
      registration: getRuntimeEnvironmentRegistration('q10')
    })
    // The drop re-resolves the owner between files; the same chat stays the same owner.
    const again = resolveNativeChatRuntimeSessionAttachmentOwner({
      sessionId: 'session-1',
      runtimeEnvironmentId: relayedId
    })
    expect(nativeChatAttachmentOwnerUnchanged(owner, again)).toBe(true)
  })

  it('is not ready while the paired machine is unknown, and a re-pair changes it', () => {
    const resolve = () =>
      resolveNativeChatRuntimeSessionAttachmentOwner({
        sessionId: 'session-1',
        runtimeEnvironmentId: relayedId
      })
    expect(resolve()).toEqual({ kind: 'not-ready' })
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 4 }])
    const before = resolve()
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }])
    expect(nativeChatAttachmentOwnerUnchanged(before, resolve())).toBe(false)
  })
})
