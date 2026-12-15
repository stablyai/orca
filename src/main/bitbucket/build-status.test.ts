import { expect, it } from 'vitest'
import { mapBitbucketBuild } from './pull-request-mappers'

it('retains build identity and state while rejecting unsafe external URLs', () => {
  expect(
    mapBitbucketBuild({
      key: 'test',
      name: ' Unit tests ',
      state: ' successful ',
      url: 'https://ci.example.com/build/1'
    })
  ).toEqual({
    id: 'test',
    name: 'Unit tests',
    state: 'SUCCESSFUL',
    url: 'https://ci.example.com/build/1'
  })
  for (const url of [
    'javascript:alert(1)',
    'file:///tmp/build',
    'https://user:secret@example.com/build',
    '//example.com/build',
    'invalid'
  ]) {
    expect(mapBitbucketBuild({ key: 'test', state: 'new-state', url })).toEqual({
      id: 'test',
      name: 'test',
      state: 'UNKNOWN',
      url: null
    })
  }
  const build = mapBitbucketBuild({
    name: 'x'.repeat(300),
    url: `https://example.com/${'x'.repeat(2048)}`
  })
  expect(build.name.length).toBe(256)
  expect(build.url).toBeNull()
})
