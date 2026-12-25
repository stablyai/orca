import { expect, it } from 'vitest'
import { acquire, release } from './github-operation-slots'

it('starts a read someone is waiting on before queued polling', async () => {
  await Promise.all(Array.from({ length: 4 }, () => acquire()))
  const started: string[] = []
  const poll = acquire().then(() => started.push('poll'))
  const hover = acquire(undefined, { next: true }).then(() => started.push('hover'))
  release()
  await hover
  expect(started).toEqual(['hover'])
  release()
  await poll
  expect(started).toEqual(['hover', 'poll'])
  for (let held = 0; held < 4; held += 1) {
    release()
  }
})
