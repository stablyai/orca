import { describe, expect, it } from 'vitest'
import { swarmLineage, swarmSteps, type BoardTask } from './cloud-bot-swarm-layout'

const task = (
  taskKey: string,
  dependsOn: string[] = [],
  extra: Partial<BoardTask> = {}
): BoardTask => ({
  taskKey,
  title: taskKey.toUpperCase(),
  kind: 'code',
  dependsOn,
  startFrom: 'base',
  state: 'planned',
  ...extra
})

const keys = (steps: BoardTask[][]) => steps.map((step) => step.map((entry) => entry.taskKey))

describe('swarmSteps', () => {
  it('places each task one step after the latest task it waits on', () => {
    const tasks = [
      task('integrate', ['api', 'docs']),
      task('api'),
      task('docs', ['schema']),
      task('schema')
    ]
    expect(keys(swarmSteps(tasks))).toEqual([['api', 'schema'], ['docs'], ['integrate']])
  })

  it('keeps going on a cycle or a dependency the board does not list', () => {
    const tasks = [task('a', ['b']), task('b', ['a']), task('c', ['missing'])]
    expect(keys(swarmSteps(tasks)).flat().sort()).toEqual(['a', 'b', 'c'])
  })
})

describe('swarmLineage', () => {
  it('names the predecessor and its accepted commit', () => {
    const api = task('api', [], { acceptedCommitSha: 'f'.repeat(40) })
    const docs = task('docs', ['api'], { startFrom: { task: 'api' } })
    expect(swarmLineage(docs, [api, docs])).toEqual({
      kind: 'task',
      taskKey: 'api',
      title: 'API',
      sha: 'f'.repeat(40)
    })
  })
})
