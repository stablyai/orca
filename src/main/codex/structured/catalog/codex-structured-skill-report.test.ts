import { expect, it } from 'vitest'
import { CodexSkillReport } from './codex-structured-skill-report'

const listing = (name: string) => ({
  data: [{ cwd: '/repo', skills: [{ name, path: `/skills/${name}` }] }]
})

it('keeps removed paths out of sends while a superseded skill list is in flight', async () => {
  const pending = Promise.withResolvers<unknown>()
  const restarted = Promise.withResolvers<unknown>()
  const lists = [Promise.resolve(listing('old')), pending.promise, restarted.promise]
  const published: string[][] = []
  const report = new CodexSkillReport({
    cwd: '/repo',
    sessionId: 'active',
    connection: { request: () => lists.shift()! },
    isCurrent: () => true,
    publish: () => {
      if (!report.pending()) {
        published.push(report.read()!.flatMap((command) => command.path ?? []))
      }
    }
  })
  await report.refresh()
  report.invalidate()
  const first = report.refresh()
  report.invalidate()
  const second = report.refresh()
  expect(report.hasSkillPath('/skills/old')).toBe(false)
  pending.resolve(listing('obsolete'))
  restarted.resolve(listing('new'))
  await Promise.all([first, second])
  expect(published).toEqual([['/skills/old'], ['/skills/new']])
  expect(report.hasSkillPath('/skills/old')).toBe(false)
  expect(report.hasSkillPath('/skills/new')).toBe(true)
})
