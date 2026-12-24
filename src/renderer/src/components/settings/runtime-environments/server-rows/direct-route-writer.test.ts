import { expect, it } from 'vitest'
import { createDirectRouteWriter } from './direct-route-writer'

it('preserves acknowledged routes across queued edits without renderer publication', async () => {
  let saved = ['existing']
  const write = createDirectRouteWriter(
    async () => saved,
    async (ids) => {
      await Promise.resolve()
      saved = ids
    }
  )
  await Promise.all([write('a', true), write('b', true), write('existing', false)])
  expect(saved).toEqual(['a', 'b'])
})
