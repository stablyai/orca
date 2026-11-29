import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { omitDefaultWorktreeMetaFieldsInMap } from '../../../../shared/worktree/metadata/meta-persisted-defaults'
import { WORKTREE_METADATA_DOMAINS } from '../../profile-save-domains'
import { serializeSelectiveProfileStateDomains } from './profile-state-authority-writes'
import { fixture } from './profile-state-delayed-authority-fixture'
import { WorkspaceSessionSaveBaseline } from './workspace-session-save-baseline'

const LOCAL = 'repo-local::/fixture/local'
const METADATA: readonly string[] = WORKTREE_METADATA_DOMAINS

describe('worktree metadata row patches', () => {
  let appDir = ''
  afterEach(() => {
    rmSync(appDir, { recursive: true, force: true })
  })

  it('sends changed rows as the whole domain JSON writes them', () => {
    const baseline = new WorkspaceSessionSaveBaseline()
    const keyed = () => ({ toJSON: (key: string) => ({ key }) })
    const kept = keyed()
    const before = { a: { comment: 'naïve 修复 ✓' }, b: kept, dropped: undefined }
    baseline.acknowledge([baseline.capture('worktreeMeta', before, 'whole').candidate])

    const after: Record<string, unknown> = { a: { comment: 'naïve 修复 ✓✓' }, b: kept, c: keyed() }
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
    ;(after.a as { comment: string }).comment = 'edited in place'
    baseline.acknowledge([baseline.capture('worktreeMeta', after, 'whole').candidate])
    ;(after.a as { comment: string }).comment = 'edited again'
    expect(baseline.capture('worktreeMeta', after, 'patch').patch?.operations).toEqual([
      { kind: 'set', path: ['a'], payload: '{"comment":"edited again"}' }
    ])
  })

  it('saves one changed row through the writer, and the whole domain after a failed write', async () => {
    appDir = mkdtempSync(join(tmpdir(), 'orca-meta-row-patches-'))
    installFakeAppEnvironment({ getPath: () => appDir })
    const { store, authority, readState } = await fixture()
    const local = hostWorktreeTarget({ id: LOCAL, hostId: 'local' })
    store.setWorktreeMeta(local, { comment: 'naïve 修复 ✓' })
    store.setWorktreeMeta(hostWorktreeTarget({ id: LOCAL, hostId: 'ssh:twin-host' }), {
      comment: 'twin'
    })
    store.setWorktreeMeta(
      hostWorktreeTarget({ id: 'repo-local::/fixture/second', hostId: 'local' }),
      {
        displayName: 'Second'
      }
    )
    await store.flushPendingOrThrowAsync()

    const saved = async () => {
      authority.captures.length = 0
      authority.patchCaptures.length = 0
      await store.flushPendingOrThrowAsync()
      return {
        replaced: authority.captures
          .flat()
          .map(({ domain }) => domain)
          .filter((domain) => METADATA.includes(domain))
          .sort(),
        patched: authority.patchCaptures
          .flat()
          .filter(({ operations }) => operations.length > 0)
          .map(({ domain, operations }) => ({
            domain,
            operations: operations.map((operation) =>
              operation.kind === 'set'
                ? { ...operation, payload: JSON.parse(operation.payload).comment }
                : operation
            )
          }))
      }
    }
    const twin = hostWorktreeTarget({ id: LOCAL, hostId: 'ssh:twin-host' })
    // The local row is regenerated from its locator row, so only the twin is stored by identity.
    const [twinKey] = Object.keys(readState().worktreeMetaByIdentity)

    store.setWorktreeMeta(local, { comment: 'naïve 修复 ✓✓' })
    expect(await saved()).toEqual({
      replaced: [],
      patched: [
        {
          domain: 'worktreeMeta',
          operations: [{ kind: 'set', path: [LOCAL], payload: 'naïve 修复 ✓✓' }]
        }
      ]
    })
    store.setWorktreeMeta(twin, { comment: 'twin, edited' })
    expect(await saved()).toEqual({
      replaced: [],
      patched: [
        {
          domain: 'worktreeMetaByIdentity',
          operations: [{ kind: 'set', path: [twinKey], payload: 'twin, edited' }]
        }
      ]
    })
    const stored = readState()
    expect(twinKey).toContain('twin-host')
    expect(
      Object.values<{ comment: string }>(stored.worktreeMetaByIdentity).map((row) => row.comment)
    ).toEqual(['twin, edited'])
    // Byte for byte what a whole-domain save writes.
    expect(JSON.stringify(stored.worktreeMeta)).toBe(
      JSON.stringify(omitDefaultWorktreeMetaFieldsInMap(store.getAllWorktreeMeta()))
    )

    authority.failNextWrite()
    store.setWorktreeMeta(local, { comment: 'after failure' })
    await expect(store.flushPendingOrThrowAsync()).rejects.toThrow('profile_state_write_failed')
    expect(await saved()).toEqual({
      replaced: ['worktreeIdentityAliases', 'worktreeMeta', 'worktreeMetaByIdentity'],
      patched: []
    })
    expect(readState().worktreeMeta[LOCAL].comment).toBe('after failure')

    store.setWorktreeMeta(local, { comment: 'patched again' })
    expect((await saved()).replaced).toEqual([])
    expect(readState().worktreeMeta[LOCAL].comment).toBe('patched again')
  })
})
