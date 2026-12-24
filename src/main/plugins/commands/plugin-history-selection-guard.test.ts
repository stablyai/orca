import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { historySourceToken } from '../../ai-vault/listing/ai-vault-history-source'
import { aiVaultSessionListCacheGeneration } from '../../ai-vault/listing/cached-session-list'
import { historySelectionGuard } from './plugin-history-selection-guard'

function selection(agent: 'kiro' | 'cline', sourcePath: string, sessionId: string) {
  const session = { hostId: 'local', agent, sessionId, workspaceId: null } as const
  return {
    revision: 'a'.repeat(64),
    historyToken: historySourceToken(aiVaultSessionListCacheGeneration(), session, sourcePath),
    sourcePath,
    session
  }
}

it('binds the projected Pi selection to its original header exactly once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-history-pi-'))
  const sourcePath = join(dir, 'transcript.jsonl')
  const generation = aiVaultSessionListCacheGeneration()
  const session = {
    hostId: 'local',
    agent: 'pi',
    sessionId: '1bb5a19d64a0f0d48a2290d738a0f2e17763b22f6d45ac0c5607744491a4effd-pi',
    workspaceId: null
  } as const
  const guardFor = (sessionId: string) =>
    historySelectionGuard({
      session,
      sourcePath,
      revision: 'a'.repeat(64),
      historyToken: historySourceToken(generation, { agent: 'pi', sessionId }, sourcePath)
    })

  try {
    const transcript = (id: string) =>
      [
        JSON.stringify({ type: 'session', id, timestamp: '2026-05-01T10:00:00.000Z' }),
        JSON.stringify({ type: 'message', message: { role: 'user', content: 'hello' } }),
        ''
      ].join('\n')
    await writeFile(sourcePath, transcript('pi/a'))
    const guard = guardFor('pi/a')
    guard.assertCurrent()
    await guard.verifySource()
    expect(() => guardFor(session.sessionId).assertCurrent()).toThrow(/no longer current/)
    await writeFile(sourcePath, transcript('pi/b'))
    await expect(guard.verifySource()).rejects.toThrow(/no longer current/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('allows absent Kiro transcripts but rejects an invalid log or missing metadata', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-history-kiro-'))
  try {
    const id = 'dc17e658-cf15-4822-80df-0f356f21879a'
    const v3 = join(dir, `sess_${id}`)
    await mkdir(v3)
    for (const [sessionId, sourcePath, log] of [
      [id, join(dir, `${id}.json`), join(dir, `${id}.jsonl`)],
      [`sess_${id}`, join(v3, 'session.json'), join(v3, 'messages.jsonl')]
    ] as const) {
      await writeFile(sourcePath, '{}')
      const guard = historySelectionGuard(selection('kiro', sourcePath, sessionId))
      await guard.verifySource()
      await mkdir(log)
      await expect(guard.verifySource()).rejects.toThrow(/no longer current/)
      await rm(log, { recursive: true })
      await rm(sourcePath)
      await expect(guard.verifySource()).rejects.toThrow(/no longer current/)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('rejects substituted, replaced and deleted Cline metadata without cache invalidation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-history-source-'))
  try {
    await mkdir(join(dir, 'first'))
    const sourcePath = join(dir, 'first', 'first.json')
    const other = join(dir, 'other.json')
    await writeFile(sourcePath, '{"session_id":"first","cwd":"/project"}')
    await writeFile(other, '{"session_id":"first","cwd":"/project"}')
    const selected = selection('cline', sourcePath, 'first')
    const guard = historySelectionGuard(selected)
    await guard.verifySource()
    await expect(
      historySelectionGuard({ ...selected, sourcePath: other }).verifySource()
    ).rejects.toThrow(/no longer current/)
    await writeFile(sourcePath, '{"session_id":"other","cwd":"/project"}')
    await expect(guard.verifySource()).rejects.toThrow(/no longer current/)
    await rm(sourcePath)
    await expect(guard.verifySource()).rejects.toThrow(/no longer current/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('rejects a stale owner when a changed cwd crosses two registered links', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-history-links-'))
  try {
    const root = await realpath(dir)
    const sourcePath = join(root, 'task', 'task.json')
    const outer = { id: 'folder:a', repoId: '', displayName: 'A', path: join(root, 'link') }
    const inner = { ...outer, id: 'folder:b', path: join(root, 'real', 'sub') }
    const child = { ...outer, id: 'folder:c', path: join(root, 'target', 'deep') }
    const type = process.platform === 'win32' ? 'junction' : 'dir'
    await mkdir(join(root, 'task'))
    await mkdir(join(root, 'real'))
    await mkdir(child.path, { recursive: true })
    await symlink(join(root, 'real'), outer.path, type)
    await symlink(join(root, 'target'), inner.path, type)
    const selected = selection('cline', sourcePath, 'task')
    const guard = (workspaceId: string) =>
      historySelectionGuard(
        { ...selected, session: { ...selected.session, workspaceId } },
        { prepare: async () => () => [outer, inner, child] }
      )
    const save = (cwd: string) => writeFile(sourcePath, JSON.stringify({ session_id: 'task', cwd }))
    const original = guard(inner.id)
    await save(inner.path)
    await original.verifySource()
    await save(join(outer.path, 'sub', 'deep'))
    await expect(original.verifySource()).rejects.toThrow(/no longer current/)
    await guard(child.id).verifySource()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('requires a unique current owner for a workspace even when the Cline row ID is unchanged', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-history-owner-'))
  try {
    await mkdir(join(dir, 'task'))
    const sourcePath = join(dir, 'task', 'task.json')
    const project = { id: 'folder:a', repoId: '', displayName: 'A', path: join(dir, 'a') }
    const child = join(project.path, 'b')
    await mkdir(child, { recursive: true })
    const nested = { ...project, id: 'folder:b', path: join(dir, 'nested-link') }
    await symlink(child, nested.path, process.platform === 'win32' ? 'junction' : 'dir')
    const worktrees = [project, nested]
    const selected = selection('cline', sourcePath, 'task')
    const guard = historySelectionGuard(
      { ...selected, session: { ...selected.session, workspaceId: 'folder:a' } },
      { prepare: async () => () => worktrees }
    )
    const save = (cwd: string) => writeFile(sourcePath, JSON.stringify({ session_id: 'task', cwd }))
    await save(project.path)
    await guard.verifySource()
    await save(await realpath(child))
    await expect(guard.verifySource()).rejects.toThrow(/no longer current/)
    await historySelectionGuard(selected).verifySource()
    await save(project.path)
    const alias = join(dir, 'alias')
    await symlink(project.path, alias, process.platform === 'win32' ? 'junction' : 'dir')
    worktrees.push({ ...project, id: 'folder:alias', path: alias })
    await expect(guard.verifySource()).rejects.toThrow(/no longer current/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
