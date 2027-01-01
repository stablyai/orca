import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  addNativeChatPendingAttachment,
  settleNativeChatPendingAttachmentReferences,
  takeNativeChatPendingAttachment
} from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { clearIntakeRefusals, getIntakeRefusals } from '../uploads/native-chat-upload-refusal-copy'
import { attachNativeChatLocalAttachmentPaths } from './native-chat-local-attachment-drop'
import type { NativeChatPendingAttachmentChips } from './native-chat-session-attachment-drop'

const SCOPES = [
  'agent-session:session-fallback-insert',
  'agent-session:session-fallback-draft',
  'agent-session:session-fallback-remote',
  'agent-session:session-fallback-launch',
  'agent-session:session-fallback-image'
]

afterEach(() => {
  SCOPES.forEach(clearIntakeRefusals)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type ChipCalls = {
  attach: { id: string; path: string }[]
  dropped: string[]
  resolved: string[]
}

// Mirrors placements.attach: live composers collect references for pill insertion, textarea
// drafts fall back to the persisted @path text.
function fallbackChips(
  scope: string,
  calls: ChipCalls,
  draftText: boolean
): NativeChatPendingAttachmentChips {
  return {
    begin: () => null,
    resolve: (id, path) => {
      calls.resolved.push(path)
      return settleNativeChatPendingAttachmentReferences(scope, [{ id, path }])
    },
    drop: (id) => {
      calls.dropped.push(id)
      return takeNativeChatPendingAttachment(scope, id) !== undefined
    },
    attachReferences: (references, options) => {
      calls.attach.push(...references)
      return settleNativeChatPendingAttachmentReferences(
        scope,
        references,
        draftText || !options?.insertReferences
          ? undefined
          : (kept) => {
              options.insertReferences!(kept.map(({ path }) => path))
              return true
            },
        options?.staged
      )
    }
  }
}

function pendingChips(scope: string, ids: readonly string[]): void {
  for (const id of ids) {
    addNativeChatPendingAttachment(scope, { id, path: '', pending: true })
  }
}

describe('local chat dropped file path fallback', () => {
  it('inserts unreadable non-image drops as absolute @path references instead of refusing them', async () => {
    const scope = 'agent-session:session-fallback-insert'
    vi.stubGlobal('window', {
      api: {
        fs: {
          stat: async ({ filePath }: { filePath: string }) => {
            if (filePath.endsWith('example.orogen')) {
              throw new Error('ENOENT: no such file or directory')
            }
            if (filePath.endsWith('data.db')) {
              throw new Error('EACCES: permission denied')
            }
            return { size: 10, isDirectory: false, mtime: 0, mode: 0o644 }
          }
        }
      }
    })
    pendingChips(scope, ['chip-orogen', 'chip-db', 'chip-txt'])
    const calls: ChipCalls = { attach: [], dropped: [], resolved: [] }
    const attachCalls: string[][] = []
    const inserted: string[] = []
    const setNotice = vi.fn()
    await attachNativeChatLocalAttachmentPaths({
      reserved: [
        { chipId: 'chip-orogen', path: 'I:\\Downloads\\example.orogen' },
        { chipId: 'chip-db', path: 'I:\\My Files\\data.db' },
        { chipId: 'chip-txt', path: 'I:\\Downloads\\notes.txt' }
      ],
      owner: { kind: 'local', structuredSessionId: 'session-fallback-insert' },
      draftScopeKey: scope,
      chips: fallbackChips(scope, calls, false),
      claimedPaths: new Set(),
      isAbandoned: () => false,
      ownerStillCurrent: () => true,
      attachResolvedPaths: (paths, _connectionId, options) => {
        attachCalls.push(paths)
        options?.operation?.apply((references) => inserted.push(...references))
      },
      setNotice
    })
    const expected = [
      'I:\\Downloads\\example.orogen',
      'I:\\My Files\\data.db',
      'I:\\Downloads\\notes.txt'
    ]
    expect(attachCalls).toEqual([expected])
    expect(calls.attach).toEqual([
      { id: 'chip-orogen', path: expected[0] },
      { id: 'chip-db', path: expected[1] },
      { id: 'chip-txt', path: expected[2] }
    ])
    expect(calls.dropped).toEqual([])
    expect(calls.resolved).toEqual([])
    expect(inserted).toEqual(expected)
    expect(getIntakeRefusals(scope)).toEqual([])
    expect(setNotice).not.toHaveBeenCalled()
  })

  it('writes quoted local paths into the composer text when no pill insertion is available', async () => {
    const scope = 'agent-session:session-fallback-draft'
    vi.stubGlobal('window', {
      api: {
        fs: {
          stat: async () => {
            throw new Error('EACCES: permission denied')
          }
        }
      }
    })
    pendingChips(scope, ['chip-orogen', 'chip-db'])
    const calls: ChipCalls = { attach: [], dropped: [], resolved: [] }
    await attachNativeChatLocalAttachmentPaths({
      reserved: [
        { chipId: 'chip-orogen', path: 'I:\\Downloads\\example.orogen' },
        { chipId: 'chip-db', path: 'I:\\My Files\\data.db' }
      ],
      owner: { kind: 'local', structuredSessionId: 'session-fallback-draft' },
      draftScopeKey: scope,
      chips: fallbackChips(scope, calls, true),
      claimedPaths: new Set(),
      isAbandoned: () => false,
      ownerStillCurrent: () => true,
      attachResolvedPaths: (_paths, _connectionId, options) => {
        options?.operation?.apply(() => {})
      },
      setNotice: vi.fn()
    })
    expect(readNativeChatComposerDraft(scope).text.trim()).toBe(
      '@I:\\Downloads\\example.orogen @"I:\\My Files\\data.db"'
    )
    expect(calls.dropped).toEqual([])
    expect(getIntakeRefusals(scope)).toEqual([])
  })

  it('keeps refusing dropped files for remote sessions that cannot read local paths', async () => {
    const scope = 'agent-session:session-fallback-remote'
    vi.stubGlobal('window', {
      api: {
        fs: {
          stat: async () => {
            throw new Error('ENOENT: no such file or directory')
          }
        }
      }
    })
    pendingChips(scope, ['chip-orogen'])
    const calls: ChipCalls = { attach: [], dropped: [], resolved: [] }
    const attachResolvedPaths = vi.fn()
    const setNotice = vi.fn()
    await attachNativeChatLocalAttachmentPaths({
      reserved: [{ chipId: 'chip-orogen', path: '/Users/me/Downloads/example.orogen' }],
      owner: {
        kind: 'runtime-session',
        sessionId: 'session-fallback-remote',
        environmentId: 'env-1'
      },
      draftScopeKey: scope,
      chips: fallbackChips(scope, calls, false),
      claimedPaths: new Set(),
      isAbandoned: () => false,
      ownerStillCurrent: () => true,
      attachResolvedPaths,
      setNotice
    })
    expect(calls.attach).toEqual([])
    expect(calls.dropped).toEqual(['chip-orogen'])
    expect(attachResolvedPaths).not.toHaveBeenCalled()
    expect(setNotice).not.toHaveBeenCalled()
    expect(getIntakeRefusals(scope).map(({ id: _id, ...rest }) => rest)).toEqual([
      { kind: 'missing', name: 'example.orogen' }
    ])
  })

  it('keeps refusing unreadable drops on a remote launch card, whose agent runs on another host', async () => {
    const scope = 'agent-session:session-fallback-launch'
    vi.stubGlobal('window', {
      api: {
        fs: {
          stat: async () => {
            throw new Error('ENOENT: no such file or directory')
          }
        }
      }
    })
    pendingChips(scope, ['chip-db'])
    const calls: ChipCalls = { attach: [], dropped: [], resolved: [] }
    const attachResolvedPaths = vi.fn()
    await attachNativeChatLocalAttachmentPaths({
      reserved: [{ chipId: 'chip-db', path: 'I:\\Downloads\\data.db' }],
      owner: {
        kind: 'local',
        structuredSessionId: 'session-fallback-launch',
        stagingScope: scope
      },
      draftScopeKey: scope,
      chips: fallbackChips(scope, calls, false),
      claimedPaths: new Set(),
      isAbandoned: () => false,
      ownerStillCurrent: () => true,
      attachResolvedPaths,
      setNotice: vi.fn()
    })
    expect(calls.attach).toEqual([])
    expect(calls.dropped).toEqual(['chip-db'])
    expect(attachResolvedPaths).not.toHaveBeenCalled()
    expect(getIntakeRefusals(scope).map(({ id: _id, ...rest }) => rest)).toEqual([
      { kind: 'missing', name: 'data.db' }
    ])
  })

  it('keeps refusing inline images that fail to store in a local chat', async () => {
    const scope = 'agent-session:session-fallback-image'
    vi.stubGlobal('window', {
      api: {
        fs: {
          stat: async () => ({ size: 10, isDirectory: false, mtime: 0, mode: 0o644 }),
          storeLocalChatImage: async () => ({ ok: false, reason: 'permission-denied' })
        }
      }
    })
    pendingChips(scope, ['chip-png'])
    const calls: ChipCalls = { attach: [], dropped: [], resolved: [] }
    const attachResolvedPaths = vi.fn()
    await attachNativeChatLocalAttachmentPaths({
      reserved: [{ chipId: 'chip-png', path: '/Users/me/Downloads/locked.png' }],
      owner: { kind: 'local', structuredSessionId: 'session-fallback-image' },
      draftScopeKey: scope,
      chips: fallbackChips(scope, calls, false),
      claimedPaths: new Set(),
      isAbandoned: () => false,
      ownerStillCurrent: () => true,
      attachResolvedPaths,
      setNotice: vi.fn()
    })
    expect(calls.attach).toEqual([])
    expect(calls.dropped).toEqual(['chip-png'])
    expect(attachResolvedPaths).not.toHaveBeenCalled()
    expect(getIntakeRefusals(scope).map(({ id: _id, ...rest }) => rest)).toEqual([
      { kind: 'permission-denied', name: 'locked.png' }
    ])
  })
})
