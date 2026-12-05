import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { serializeSelectiveProfileStateDomains } from './profile-state-authority-writes'
import { fixture } from './profile-state-delayed-authority-fixture'
import { WorkspaceSessionSaveBaseline } from './workspace-session-save-baseline'

const LOCAL = 'repo-local::/fixture/local'
const NOW = 1_700_000_000_000

// JSON.rawJSON (Node 21+) is not in this TypeScript lib yet.
const jsonWithRaw: JSON & { rawJSON?: (text: string) => unknown } = JSON
function rawJson(text: string): unknown {
  const make = jsonWithRaw.rawJSON
  if (typeof make !== 'function') {
    throw new Error('JSON.rawJSON is unavailable')
  }
  return make(text)
}

describe('worktree metadata row patches', () => {
  let appDir = ''
  afterEach(() => {
    vi.useRealTimers()
    rmSync(appDir, { recursive: true, force: true })
  })

  it('sends changed rows as the whole domain JSON writes them', () => {
    const baseline = new WorkspaceSessionSaveBaseline()
    const keyed = () => ({ toJSON: (key: string) => ({ key }) })
    const kept = keyed()
    const before = { a: { comment: 'naïve 修复 ✓' }, b: kept, dropped: undefined }
    baseline.acknowledge([baseline.capture('worktreeMeta', before, 'whole').candidate])

    const edited = { comment: 'naïve 修复 ✓✓' }
    const after = { a: edited, b: kept, c: keyed() }
    const { patch } = baseline.capture('worktreeMeta', after, 'patch')

    expect(patch?.operations).toEqual([
      { kind: 'set', path: ['a'], payload: '{"comment":"naïve 修复 ✓✓"}' },
      { kind: 'set', path: ['c'], payload: '{"key":"c"}' }
    ])
    expect(
      serializeSelectiveProfileStateDomains({ worktreeMeta: after }, new Set(['worktreeMeta']))
    ).toEqual([
      {
        domain: 'worktreeMeta',
        payload: '{"a":{"comment":"naïve 修复 ✓✓"},"b":{"key":"b"},"c":{"key":"c"}}'
      }
    ])

    // Content, not identity: an entry edited in place still saves.
    edited.comment = 'edited in place'
    baseline.acknowledge([baseline.capture('worktreeMeta', after, 'whole').candidate])
    edited.comment = 'edited again'
    expect(baseline.capture('worktreeMeta', after, 'patch').patch?.operations).toEqual([
      { kind: 'set', path: ['a'], payload: '{"comment":"edited again"}' }
    ])
  })

  it('saves whole what only the whole domain JSON writes byte for byte, and removes dropped rows', () => {
    const baseline = new WorkspaceSessionSaveBaseline()
    const acknowledged = (value: unknown) =>
      baseline.acknowledge([baseline.capture('worktreeMeta', value, 'whole').candidate])
    const patchOf = (value: unknown) => baseline.capture('worktreeMeta', value, 'patch').patch

    acknowledged({ a: { comment: 'a' }, b: { comment: 'b' } })
    expect(patchOf({ a: { comment: 'a' } })?.operations).toEqual([{ kind: 'remove', path: ['b'] }])
    acknowledged({ a: { comment: 'a' } })
    expect(patchOf({})?.operations).toEqual([{ kind: 'remove', path: ['a'] }])
    expect(
      serializeSelectiveProfileStateDomains({ worktreeMeta: {} }, new Set(['worktreeMeta']))
    ).toEqual([{ domain: 'worktreeMeta', payload: '{}' }])

    // Proxies and raw JSON are normalized across the whole domain, so those saves go whole.
    acknowledged({ a: { comment: 'a' } })
    expect(patchOf(new Proxy({ a: { comment: 'b' } }, {}))).toBeUndefined()
    acknowledged({ a: { comment: 'a' } })
    expect(patchOf({ a: new Proxy({ comment: 'b' }, {}) })).toBeUndefined()
    acknowledged({ a: { comment: 'a' } })
    expect(patchOf({ a: { comment: rawJson('"b"') } })).toBeUndefined()
    // Once such a whole save is acknowledged it leaves no baseline, so the next save is whole too.
    acknowledged({ a: { comment: rawJson('"b"') } })
    expect(patchOf({ a: { comment: 'c' } })).toBeUndefined()
  })

  it('stores what a whole save stores, through a failed write and after it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    appDir = mkdtempSync(join(tmpdir(), 'orca-meta-row-patches-'))
    installFakeAppEnvironment({ getPath: () => appDir })
    const { store, authority, readState } = await fixture()
    const local = hostWorktreeTarget({ id: LOCAL, hostId: 'local' })
    const twin = hostWorktreeTarget({ id: LOCAL, hostId: 'ssh:twin-host' })
    store.setWorktreeMeta(local, { comment: 'naïve 修复 ✓' })
    store.setWorktreeMeta(twin, { instanceId: 'instance-twin', comment: 'twin' })
    store.setWorktreeMeta(
      hostWorktreeTarget({ id: 'repo-local::/fixture/second', hostId: 'local' }),
      { instanceId: 'instance-second', displayName: 'Second' }
    )
    await store.flushPendingOrThrowAsync()
    store.setWorktreeMeta(local, { comment: 'naïve 修复 ✓✓' })
    await store.flushPendingOrThrowAsync()
    store.setWorktreeMeta(twin, { comment: 'twin, edited' })
    await store.flushPendingOrThrowAsync()

    const localRow = (comment: string) =>
      `{"instanceId":"instance-local","projectId":"project-fixture","hostId":"local","projectHostSetupId":"setup-local","displayName":"Fixture local","comment":"${comment}","linkedPR":42,"isUnread":true,"isPinned":true,"sortOrder":1,"lastActivityAt":${NOW},"createdAt":${NOW}}`
    const remoteRow = `{"instanceId":"instance-remote","projectId":"project-fixture","hostId":"ssh:build-host","projectHostSetupId":"setup-remote","displayName":"Fixture remote","comment":"Preserve this comment","linkedPR":42,"isUnread":true,"isPinned":true,"sortOrder":1,"lastActivityAt":${NOW},"createdAt":${NOW}}`
    const secondRow = `{"instanceId":"instance-second","displayName":"Second","comment":"","isUnread":false,"sortOrder":${NOW},"lastActivityAt":0,"workspaceStatus":"in-progress","hostId":"local"}`
    const stored = () => {
      const state = readState()
      return [
        JSON.stringify(state.worktreeMeta),
        JSON.stringify(state.worktreeMetaByIdentity),
        JSON.stringify(state.worktreeIdentityAliases)
      ]
    }
    // Defaulted fields (linkedIssue, isArchived, ...) stay omitted; the local row is regenerated
    // from its locator row, so only the twin is stored by identity.
    const byIdentity = `{"wt2:ssh%3Atwin-host:instance-twin":{"instanceId":"instance-twin","displayName":"","comment":"twin, edited","isUnread":false,"sortOrder":${NOW},"lastActivityAt":0,"workspaceStatus":"in-progress","hostId":"ssh:twin-host"}}`
    const aliases =
      '{"local|repo-local::/fixture/local":["wt2:local:instance-local"],"ssh:twin-host|repo-local::/fixture/local":["wt2:ssh%3Atwin-host:instance-twin"],"local|repo-local::/fixture/second":["wt2:local:instance-second"]}'
    expect(stored()).toEqual([
      `{"${LOCAL}":${localRow('naïve 修复 ✓✓')},"repo-remote::/fixture/remote":${remoteRow},"repo-local::/fixture/second":${secondRow}}`,
      byIdentity,
      aliases
    ])

    authority.failNextWrite()
    store.setWorktreeMeta(local, { comment: 'after failure' })
    await expect(store.flushPendingOrThrowAsync()).rejects.toThrow('profile_state_write_failed')
    await store.flushPendingOrThrowAsync()
    expect(stored()[0]).toContain(localRow('after failure'))
    store.setWorktreeMeta(local, { comment: 'patched again' })
    await store.flushPendingOrThrowAsync()
    expect(stored()).toEqual([
      `{"${LOCAL}":${localRow('patched again')},"repo-remote::/fixture/remote":${remoteRow},"repo-local::/fixture/second":${secondRow}}`,
      byIdentity,
      aliases
    ])
  })

  it('stores a prior id recorded on a row that already holds the new locator', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    appDir = mkdtempSync(join(tmpdir(), 'orca-meta-row-patches-'))
    installFakeAppEnvironment({ getPath: () => appDir })
    const { store, readState } = await fixture()
    const moved = 'repo-local::/fixture/moved'
    const before = 'repo-local::/fixture/before-move'
    store.setWorktreeMeta(hostWorktreeTarget({ id: moved, hostId: 'local' }), {
      instanceId: 'instance-moved'
    })
    await store.flushPendingOrThrowAsync()
    // A second save serializes the unchanged row through the per-row memo.
    store.setWorktreeMeta(hostWorktreeTarget({ id: LOCAL, hostId: 'local' }), { comment: 'other' })
    await store.flushPendingOrThrowAsync()

    store.migrateWorktreeIdentity(hostWorktreeTarget({ id: before, hostId: 'local' }), moved)
    await store.flushPendingOrThrowAsync()

    expect(readState().worktreeMeta[moved].priorWorktreeIds).toEqual([before])
    expect(store.getWorktreeMetaForHost(moved, 'local')?.priorWorktreeIds).toEqual([before])
  })
})
