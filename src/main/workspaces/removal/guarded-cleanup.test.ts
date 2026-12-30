import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  setupTerminals,
  WORKTREE_ID
} from '../../runtime/terminal/layout/orca-runtime-layout-owner-start-fixture'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { CleanupGate } from './cleanup-gate'
import { DraftHolds } from './guarded-cleanup'

const target = { host: 'local', id: 'one', instance: 'first', roots: ['/repo'] }

it('blocks both orders of admission, even across path reuse, without locking other hosts', () => {
  const gate = new CleanupGate()
  const before = gate.revision(target)
  const finish = gate.admit(target)
  expect(() => gate.reserve(target)).toThrow('workspace_busy')
  const during = gate.revision(target)
  finish()
  expect(gate.revision(target)).not.toBe(before)
  expect(gate.revision(target)).not.toBe(during)
  const release = gate.reserve(target)
  const child = { ...target, id: 'two', instance: 'next', roots: ['/repo/sub'] }
  expect(() => gate.admit(child)).toThrow('removal_in_progress')
  gate.admit({ ...child, host: 'other' })()
  release()
  const next = gate.reserve(child)
  release()
  expect(() => gate.admit(target)).toThrow('removal_in_progress')
  next()
})

it('retains both desktop holds across restart and refuses sibling and stale releases', async () => {
  const dir = await mkdtemp(join(homedir(), '.cache', 'orca-guarded-cleanup-34280-'))
  try {
    const a = randomBytes(32).toString('hex')
    const c = randomBytes(32).toString('hex')
    const gate = new CleanupGate()
    const first = new DraftHolds(dir, gate)
    expect(await first.inspect(target)).toBe('unknown')
    await first.coverNew(target)
    const pending = first.acquire(target, 'paired', a, 1)
    expect(() => gate.reserve(target)).toThrow('workspace_busy')
    const grant = await pending
    const other = await first.acquire(target, 'paired', c, 1)
    const restarted = new DraftHolds(dir, new CleanupGate())
    expect(await restarted.inspect(target)).toBe('held')
    await expect(restarted.release(target, 'paired', c, grant)).rejects.toThrow('invalid_grant')
    await restarted.release(target, 'paired', a, grant)
    expect(await restarted.inspect(target)).toBe('held')
    await restarted.acquire(target, 'paired', a, 2)
    await expect(restarted.release(target, 'paired', a, grant)).rejects.toThrow('invalid_grant')
    await restarted.release(target, 'paired', c, other)
    expect(await restarted.inspect(target)).toBe('held')
    const current = await restarted.acquire(target, 'paired', a, 2)
    await restarted.release(target, 'paired', a, current)
    expect(await restarted.inspect(target)).toBe('clear')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('rejects missing instance evidence, same-path replacement and a later settled worker', async () => {
  const { queryBotOrchestrationRows } =
    await import('../cleanup/scan/workspace-cleanup-bot-orchestration-queries')
  const rows = () => queryBotOrchestrationRows(db, [target.id])
  const { dispatchCleanupProof } = await import('./dispatch-cleanup-proof')
  const db = new OrchestrationDb(':memory:')
  try {
    db.db.exec(`INSERT INTO runs(id,objective) VALUES('r','probe');
 INSERT INTO dispatch_contexts(id,run_id,task_id,status) VALUES('a','r','t','failed'),('b','r','t2','completed');
 INSERT INTO worker_dispatches(dispatch_id,state,stage,worktree_id,effects) VALUES('a','failed','released','one','[]')`)
    const check = () => dispatchCleanupProof(rows(), target, 'a')
    expect(check()).toBe('ownership_unverifiable')
    const bind = db.db.prepare("UPDATE worker_dispatches SET effects=? WHERE dispatch_id='a'")
    const creation = {
      kind: 'worktree',
      action: 'created_child',
      id: 'one',
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      worktreeInstanceId: 'first'
    }
    bind.run(JSON.stringify([creation]))
    expect(check()).toEqual({ sessions: new Set() })
    db.db
      .prepare(`INSERT INTO worker_terminal_resources(id,origin_dispatch_id,owner_dispatch_id,worktree_id,terminal_handle,ownership_state,release_state,host_scope,process_incarnation,release_completed_at)
    VALUES ('res','a','a','one','term_a','released','released',?,'structured:chat-a','2026-10-01 00:00:05')`)
      .run(creation.hostScope)
    bind.run(JSON.stringify([creation, { kind: 'terminal', id: 'term_a', sessionId: 'chat-a' }]))
    const chats = new Map([['chat-a', Date.parse('2026-10-01T00:00:01Z')]])
    expect(dispatchCleanupProof(rows(), target, 'a', [], chats)).toEqual({
      sessions: new Set(['chat-a'])
    })
    chats.set('unrelated', Date.parse('2026-10-01T00:00:02Z'))
    expect(dispatchCleanupProof(rows(), target, 'a', [], chats)).toBe('attached_conversation')
    chats.delete('unrelated')
    chats.set('chat-a', Date.parse('2026-10-01T00:00:08Z'))
    expect(dispatchCleanupProof(rows(), target, 'a', [], chats)).toBe('attached_conversation')
    expect(dispatchCleanupProof(rows(), { ...target, instance: 'other' }, 'a')).toBe(
      'ownership_unverifiable'
    )
    db.db.exec(
      "INSERT INTO worker_dispatches(dispatch_id,state,stage,worktree_id,effects) VALUES('b','starting','worktree_created','one','[]')"
    )
    expect(check()).toBe('dispatch_reassigned')
    db.db.exec(
      "UPDATE worker_dispatches SET state='succeeded', stage='released' WHERE dispatch_id='b'"
    )
    expect(check()).toBe('dispatch_reassigned')
  } finally {
    db.close()
  }
})

it('rechecks Git changes after a clean local-only branch passed without refreshing the index', async () => {
  const { guardedGitPreflight } = await import('./guarded-git-preflight')
  const { execFileSync } = await import('node:child_process')
  const { writeFile, readFile, realpath } = await import('node:fs/promises')
  const dir = await realpath(
    await mkdtemp(join(homedir(), '.cache', 'orca-guarded-cleanup-34280-'))
  )
  const repo = join(dir, 'repo'),
    wt = join(dir, 'wt')
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
  try {
    git('init', '-q', '-b', 'main', repo)
    await writeFile(join(repo, 'file'), 'clean')
    git('-C', repo, 'add', 'file')
    git(
      '-C',
      repo,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgSign=false',
      'commit',
      '-qm',
      'initial'
    )
    git('-C', repo, 'worktree', 'add', '-q', '-b', 'topic', wt)
    const head = git('-C', wt, 'rev-parse', 'HEAD')
    const index = join(git('-C', wt, 'rev-parse', '--absolute-git-dir'), 'index')
    const before = await readFile(index)
    const verify = await guardedGitPreflight(repo, wt, head)
    await expect(guardedGitPreflight(repo, wt, '0'.repeat(40))).rejects.toThrow('head_mismatch')
    await writeFile(join(wt, 'new'), 'keep')
    await expect(verify()).rejects.toThrow(/uncommitted|changes|untracked/i)
    const after = await readFile(index)
    expect(after.length).toBe(before.length)
    expect(after.equals(before)).toBe(true)
    expect(git('-C', repo, 'rev-parse', 'topic')).toBe(head)
    expect(await readFile(join(wt, 'new'), 'utf8')).toBe('keep')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('keeps missing legacy participants scoped to the roots a desktop saw, including after restart', async () => {
  const dir = await mkdtemp(join(homedir(), '.cache', 'orca-guarded-cleanup-34280-'))
  try {
    const gate = new CleanupGate()
    const stores = new DraftHolds(dir, gate)
    const other = { ...target, id: 'other', roots: ['/unrelated'] }
    await stores.coverNew(target)
    await stores.coverNew(other)
    const unlock = gate.reserve(target)
    try {
      await expect(stores.noteLegacyDesktop([target.id])).rejects.toThrow('removal_in_progress')
    } finally {
      unlock()
    }
    await stores.noteLegacyDesktop([target.id])
    const reopened = new DraftHolds(dir, new CleanupGate())
    expect(await reopened.inspect(target)).toBe('unknown')
    expect(await reopened.inspect(other)).toBe('clear')
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
})

it('allows exactly the owning synchronous purge and rejects late and foreign callbacks', () => {
  const gate = new CleanupGate()
  const recheck = async () => {}
  const leave = gate.reserve(target)
  gate.bindRecheck(target, recheck)
  gate.commit(recheck, () => {
    gate.assertWritable(target)
    expect(() => gate.assertWritable(target)).toThrow('removal_in_progress')
  })
  expect(() =>
    gate.commit(
      async () => {},
      () => gate.assertWritable(target)
    )
  ).toThrow('removal_in_progress')
  leave()
  const final = gate.reserve(target)
  try {
    expect(() => gate.commit(recheck, () => gate.assertWritable(target))).toThrow(
      'removal_in_progress'
    )
  } finally {
    final()
  }
})

it('keeps corrupt mail wake evidence and fences a claim against cleanup', async () => {
  const { MailWakeAttempts } =
    await import('../../runtime/orchestration/mailbox/routing/mail-wake-attempts')
  const { cleanupGate } = await import('./cleanup-gate')
  const db = new OrchestrationDb(':memory:')
  try {
    const attempts = new MailWakeAttempts({ db: () => db, pty: () => null })
    const record = {
      paneKey: 'test:1',
      worktreeId: target.id,
      agent: 'codex' as const,
      providerSession: { key: 'session_id' as const, id: '11111111-1111-4111-8111-111111111111' },
      prompt: 'test',
      state: 'waiting' as const,
      capturedAt: 1,
      updatedAt: 2
    }
    const before = cleanupGate.revision(target)
    const leave = cleanupGate.reserve(target)
    try {
      expect(() => attempts.claim(record)).toThrow('removal_in_progress')
    } finally {
      leave()
    }
    expect(db.mailWakeAttempts.listMailWakeAttempts('inspect')).toEqual([])
    const claimed = attempts.claim(record)
    expect(cleanupGate.revision(target)).not.toBe(before)
    expect(db.mailWakeAttempts.listMailWakeAttempts('inspect')).toMatchObject([
      { worktreeId: 'one' }
    ])
    expect(claimed && attempts.settle(claimed)).toBe(true)
    db.db.exec(
      "INSERT INTO mail_wake_attempts(pane_key,id,record,started_at) VALUES ('invalid','a','bad',1)"
    )
    expect(() => db.mailWakeAttempts.listMailWakeAttempts('inspect')).toThrow(
      'Could not verify pending mail wakes.'
    )
    expect(db.db.prepare('SELECT record FROM mail_wake_attempts').get()).toMatchObject({
      record: 'bad'
    })
  } finally {
    db.close()
  }
})

it('holds off cleanup while a real terminal spawn waits for the workspace lease', async () => {
  const { WorktreeTerminalLeases } =
    await import('../../runtime/terminal/stop/worktree-terminal-leases')
  const { hostWorktreeTarget } = await import('#shared/worktree/host-qualified-identity')
  const { cleanupGate, cleanupTarget } = await import('./cleanup-gate')
  const leases = new WorktreeTerminalLeases(() => {})
  const workspace = hostWorktreeTarget({ id: 'project::/test/guarded', hostId: 'local' })
  const scope = cleanupTarget(workspace.id, 'local', 'i')
  const token = cleanupGate.revision(scope)
  const unlock = await leases.acquire(workspace.id, 'exclusive')
  const spawn = leases.acquireSpawn(workspace, {})
  try {
    expect(cleanupGate.revision(scope)).not.toBe(token)
    expect(() => cleanupGate.reserve(scope)).toThrow('workspace_busy')
  } finally {
    unlock()
  }
  const finished = await spawn
  try {
    expect(() => cleanupGate.reserve(scope)).toThrow('workspace_busy')
  } finally {
    finished()
  }
  const release = cleanupGate.reserve(scope)
  try {
    await expect(leases.acquireSpawn(workspace, {})).rejects.toThrow('removal_in_progress')
  } finally {
    release()
    cleanupGate.forget(scope)
  }
})

it('retains unconfirmed editor releases across a restart without restoring write permission', async () => {
  const { PendingEditorReleases } = await import('../../ipc/pending-editor-releases')
  const { randomUUID } = await import('node:crypto')
  const dir = await mkdtemp(join(homedir(), '.cache', 'orca-guarded-cleanup-34280-'))
  try {
    const pending = new PendingEditorReleases(dir)
    const a = randomUUID(),
      b = randomUUID()
    const entry = (windowKey: string) => ({
      windowKey,
      environment: 'paired',
      worktreeId: 'ws',
      instance: 'original',
      pairingRevision: 4,
      proof: randomBytes(32).toString('hex'),
      grant: randomUUID()
    })
    await Promise.all([pending.put(a, entry('first')), pending.put(b, entry('second'))])
    const restarted = new PendingEditorReleases(dir)
    expect((await restarted.restore()).get(a)?.windowKey).toBe('first')
    await restarted.put(a)
    const left = await new PendingEditorReleases(dir).restore()
    expect(left.has(a)).toBe(false)
    expect(left.get(b)?.windowKey).toBe('second')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('retires an exited terminal tab after the guarded close recheck without stopping a process', async () => {
  const { runtime, terminals, store, showInWindow } = await setupTerminals(1)
  const { ptyId, tabId } = terminals[0]!
  await showInWindow(tabId!)
  runtime.parts.records.terminalRunFacts.recordSpawnCommit({ id: ptyId! })
  await runtime.parts.exits.onPtyExit(ptyId!, 0)
  const tabs = () =>
    store.getWorkspaceSession().tabsByWorktree[WORKTREE_ID]?.map((tab) => tab.id) ?? []
  expect(tabs()).toContain(tabId)
  const result = await runtime.parts.stops.closeTerminalsForWorktree(`id:${WORKTREE_ID}`, {
    recheckCleanup: async () => {
      expect(tabs()).toContain(tabId)
    }
  })
  expect(result).toMatchObject({ closed: 1, stopped: 0, retiredSurfaces: true })
  expect(tabs()).not.toContain(tabId)
})
