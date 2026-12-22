import { expect, it } from 'vitest'
import { checkedHttpsUrl } from './quibo-https-url'

it('passes only plain https web links', () => {
  expect(checkedHttpsUrl('https://github.com/acme/shop/pull/7')).toBe(
    'https://github.com/acme/shop/pull/7'
  )
  for (const unsafe of [
    null,
    '',
    'http://github.com/acme/shop/pull/7',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'github.com/acme/shop',
    'https://github.com@evil.example/pull/7',
    'https://user:secret@github.com/acme'
  ]) {
    expect(checkedHttpsUrl(unsafe)).toBeNull()
  }
})
