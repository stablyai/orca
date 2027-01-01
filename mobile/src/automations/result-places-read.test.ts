import { expect, it } from 'vitest'
import { resultPlacesRead } from './result-places-read'

const read = (result: unknown) =>
  resultPlacesRead.interpret({ id: '1', ok: true, result, _meta: { runtimeId: 'r' } })

it('keeps the places of a newer computer that also lists an app this phone does not know', () => {
  const known = { ref: 'telegram:9:-1', app: 'telegram', name: 'Garden team' }
  const answer = read({
    places: [{ ref: 'pigeon:1', app: 'pigeon', name: 'Loft' }, known],
    failed: ['pigeon', 'lark'],
    saved: { gone: true }
  })
  expect(answer).toMatchObject({ places: [known], failed: ['lark'], saved: { gone: true } })
  // An older Orca Cloud lists none at all, which is not an empty list.
  expect(read({ places: null }).places).toBeNull()
})
