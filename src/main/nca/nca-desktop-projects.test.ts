import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { syncNcaDesktopProjects, type NcaProjectRequest } from './nca-desktop-projects'
import { updateNcaVisibility } from './nca-project-visibility'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), 'orca-nca-desktop-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const proof = (id: string, cwd: string) => ({ id, cwd, parent: null, archived: false })

it('requires both native id and execution directory and skips archived or nested threads', async () => {
  const candidate = { nativeId: 'nca-id', cwd: root }
  for (const row of [
    proof('another', root),
    proof('nca-id', tmpdir()),
    { ...proof('nca-id', root), archived: true },
    { ...proof('nca-id', root), parent: 'parent' }
  ]) {
    const result = await syncNcaDesktopProjects(
      [candidate],
      async (requests) => {
        expect(requests.map((r) => r.method)).toEqual(['nca/thread/list'])
        return [{ id: 2, result: { threads: [row] } }]
      },
      true
    )
    expect(result).toMatchObject({ added: [], unverified: 1 })
  }
})

it('preserves concurrent edits, unknown project fields, order and pin state on retry', async () => {
  const before = { path: tmpdir(), pinned: false, expanded: true }
  const edited = { ...before, pinned: true, expanded: false, extra: 'keep' }
  const other = { path: join(root, 'other'), pinned: false, expanded: true }
  const candidate = { nativeId: 'id', cwd: root }
  let writes = 0
  const rpc: NcaProjectRequest = async ([q]) => {
    if (q.method === 'nca/thread/list') {
      return [{ id: 2, result: { threads: [proof('id', root)] } }]
    }
    if (q.method === 'nca/projects/read') {
      return [
        { id: 2, result: { revision: writes + 1, projects: writes ? [edited, other] : [before] } }
      ]
    }
    expect(q.method).toBe('nca/projects/update')
    writes++
    if (writes === 1) {
      return [{ id: 2, error: { code: -32009 } }]
    }
    expect(q.params).toEqual({
      expectedRevision: 2,
      projects: [edited, other, { path: root, pinned: false, expanded: false }]
    })
    return [{ id: 2, result: { revision: 3, projects: q.params.projects } }]
  }
  expect((await syncNcaDesktopProjects([candidate, candidate], rpc, true)).added).toEqual([root])
  expect(writes).toBe(2)
})

it('requires opt-in and respects manual removal even when another chat opens in that directory', async () => {
  let calls = 0,
    writes = 0
  const rpc: NcaProjectRequest = async ([q]) => {
    calls++
    if (q.method === 'nca/thread/list') {
      return [{ id: 2, result: { threads: [proof('one', root), proof('two', root)] } }]
    }
    if (q.method === 'nca/projects/read') {
      return [{ id: 2, result: { projects: [], revision: writes } }]
    }
    writes++
    return [{ id: 2, result: { projects: q.params.projects, revision: writes } }]
  }
  const candidate = [{ nativeId: 'one', cwd: root }]
  await updateNcaVisibility(root, candidate, rpc, 'automatic')
  expect(calls).toBe(0)
  await updateNcaVisibility(root, candidate, rpc, 'enable')
  expect(writes).toBe(1)
  await updateNcaVisibility(root, [{ nativeId: 'two', cwd: root }], rpc, 'automatic')
  expect(writes).toBe(1)
  await updateNcaVisibility(root, candidate, rpc, 'automatic')
  expect(calls).toBe(4)
})
