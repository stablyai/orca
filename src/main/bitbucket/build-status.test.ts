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
    'invalid',
    'http://localhost:3000/build',
    'https://workspace.localhost:8443/build',
    'http://localhost.:3000/build',
    'http://127.0.0.2:3000/build',
    'http://2130706433:3000/build',
    'http://0x7f000001:3000/build',
    'http://[::1]:3000/build',
    'http://[::ffff:127.0.0.1]:3000/build',
    'http://0.0.0.0:3000/build',
    'http://[::]:3000/build'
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
