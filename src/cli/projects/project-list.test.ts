import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { PROJECT_HANDLERS } from './project'

afterEach(() => {
  vi.restoreAllMocks()
})

type ListedProject = { id: string; tags: string[] }

function isListedProject(value: unknown): value is ListedProject {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  if (!('id' in value) || typeof value.id !== 'string') {
    return false
  }
  if (!('tags' in value) || !Array.isArray(value.tags)) {
    return false
  }
  return value.tags.every((tag) => typeof tag === 'string')
}

function listedProjects(raw: unknown): ListedProject[] {
  if (!Array.isArray(raw) || !raw.every(isListedProject)) {
    throw new Error('expected project list JSON')
  }
  return raw
}

function listClient(projects: unknown[]): RuntimeClient {
  const client = new RuntimeClient('/mock/orca')
  vi.spyOn(client, 'call').mockResolvedValue({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'mock-host' },
    result: { projects }
  })
  return client
}

async function listJson(
  projects: unknown[],
  flags = new Map<string, string | boolean>()
): Promise<ListedProject[]> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await PROJECT_HANDLERS['project list']!({
    flags,
    client: listClient(projects),
    cwd: '.',
    json: true
  })
  const parsed: unknown = JSON.parse(String(log.mock.calls[0]?.[0]))
  const rows =
    typeof parsed === 'object' &&
    parsed !== null &&
    'result' in parsed &&
    typeof parsed.result === 'object' &&
    parsed.result !== null &&
    'projects' in parsed.result
      ? parsed.result.projects
      : undefined
  return listedProjects(rows)
}

describe('orca project list tags', () => {
  it('always includes a tags array in JSON, including [] for untagged projects', async () => {
    const projects = await listJson([
      { id: 'p1', displayName: 'Notes' },
      { id: 'p2', displayName: 'Thesis', tags: ['research', 'student-supervision'] }
    ])
    expect(projects).toEqual([
      expect.objectContaining({ id: 'p1', tags: [] }),
      expect.objectContaining({
        id: 'p2',
        tags: ['research', 'student-supervision']
      })
    ])
  })

  it('filters --tag case-insensitively against normalized project tags', async () => {
    const projects = await listJson(
      [
        { id: 'notes', displayName: 'Notes' },
        { id: 'thesis', displayName: 'Thesis', tags: ['research', 'student-supervision'] },
        { id: 'course', displayName: 'Course', tags: ['teaching'] }
      ],
      new Map<string, string | boolean>([['tag', 'Research']])
    )
    expect(projects.map((project) => project.id)).toEqual(['thesis'])
    expect(projects[0]?.tags).toEqual(['research', 'student-supervision'])
  })

  it('rejects a --tag that normalizes to empty', async () => {
    await expect(
      listJson(
        [{ id: 'p1', displayName: 'Notes' }],
        new Map<string, string | boolean>([['tag', '---']])
      )
    ).rejects.toBeInstanceOf(RuntimeClientError)
  })

  it.each(['\tresearch', 'research\n', '   '])(
    'rejects a --tag Settings would reject: %j',
    async (tag) => {
      await expect(
        listJson(
          [{ id: 'p1', displayName: 'Thesis', tags: ['research'] }],
          new Map<string, string | boolean>([['tag', tag]])
        )
      ).rejects.toBeInstanceOf(RuntimeClientError)
    }
  )

  it('prints tags in human output only for tagged projects', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await PROJECT_HANDLERS['project list']!({
      flags: new Map<string, string | boolean>(),
      client: listClient([
        { id: 'p1', displayName: 'Notes' },
        { id: 'p2', displayName: 'Thesis', tags: ['research', 'student-supervision'] }
      ]),
      cwd: '.',
      json: false
    })
    expect(String(log.mock.calls[0]?.[0])).toBe(
      'p1  Notes  no-provider\np2  Thesis  no-provider  tags:research,student-supervision'
    )
  })
})
