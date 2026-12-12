import { describe, expect, it } from 'vitest'
import { resolveBrowserNavigationTarget } from '../../../../../shared/browser/navigation/browser-url'
import { classifyHostUrl } from './tab-create-entry-url-classification'

describe('classifyHostUrl scheme', () => {
  it.each([
    ['foo.local', 'http://foo.local/'],
    ['foo.local:3000', 'http://foo.local:3000/'],
    ['my-app.localhost', 'http://my-app.localhost/'],
    ['my-app.localhost:3000', 'http://my-app.localhost:3000/'],
    ['FOO.LOCAL:3000', 'http://foo.local:3000/'],
    ['localhost:3000', 'http://localhost:3000/'],
    ['192.168.1.5:3000', 'http://192.168.1.5:3000/'],
    ['example.com', 'https://example.com/'],
    ['8.8.8.8', 'https://8.8.8.8/'],
    ['example.local.com', 'https://example.local.com/'],
    ['example.localhost.com:3000', 'https://example.localhost.com:3000/']
  ])('%s opens %s', (input, expected) => {
    expect(classifyHostUrl(input)).toEqual({ kind: 'host-url', url: expected })
  })

  it.each([
    'foo.local',
    'foo.local:3000',
    'my-app.localhost',
    'my-app.localhost:3000',
    'example.com'
  ])('matches the address bar for %s', (input) => {
    const addressBar = resolveBrowserNavigationTarget(input)?.url
    expect(classifyHostUrl(input)).toEqual({ kind: 'host-url', url: addressBar })
  })
})
