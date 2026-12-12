import { describe, expect, it } from 'vitest'
import { parseBrowserPasswordCsv } from './browser-password-csv-import'
import { toBrowserPasswordOrigin } from './browser-password-origin'

describe('parseBrowserPasswordCsv multi-address url cell', () => {
  it.each([
    ['Bitwarden multi-URL with port', 'https://a.test:8443,https://b.test', 'https://a.test:8443'],
    ['Proton Pass multi-URL', 'https://a.test, https://b.test', 'https://a.test'],
    ['scheme-less later address', 'https://a.test,b.test/c', 'https://a.test'],
    ['empty comma slots before next URL', 'https://a.test,,,https://b.test', 'https://a.test'],
    [
      'later address with @ (Proton Pass with userinfo)',
      'https://user:pass@a.test, user@intranet',
      'https://a.test'
    ],
    [
      'non-whitespace comma before @ after host fails closed',
      'https://evil.test,mailto:x@victim.com/login',
      null
    ],
    [
      'encoded-dot host before @ fails closed',
      'https://evil%2ecom,mailto:x@victim.com/login',
      null
    ],
    [
      'scheme-without-slashes URL with comma in path',
      'https:example.com/a,b',
      'https://example.com'
    ],
    [
      'ambiguous bare @-item fails closed even with query URL',
      'https://alice.smith,pw@example.com/login?next=a,https://evil.test',
      null
    ],
    [
      'non-web app URI before web URL',
      'androidapp://com.a.app,https://a.test,https://b.test',
      'https://a.test'
    ],
    [
      'single URL with commas in userinfo, path and query',
      'https://alice,pw:secret@a.test/x,y:z?k=1,2',
      'https://a.test'
    ],
    ['malformed comma typo in host', 'https://www.example,com:443/login', null]
  ])('resolves %s', (_case, cell, expectedOrigin) => {
    const result = parseBrowserPasswordCsv(
      `login_uri,login_username,login_password\n"${cell}",alice,pw`
    )
    expect(result.rows).toHaveLength(1)
    expect(toBrowserPasswordOrigin(result.rows[0].url)).toBe(expectedOrigin)
  })
})

describe('parseBrowserPasswordCsv RFC 4180', () => {
  it('handles BOM, quotes, escaped quotes, embedded newlines and no trailing newline', () => {
    const result = parseBrowserPasswordCsv(
      '﻿url,username,password,note\n"https://example.com/login","al,ice","p""a\r\nss","line1\nline2"'
    )
    expect(result.rows).toEqual([
      {
        url: 'https://example.com/login',
        username: 'al,ice',
        password: 'p"a\r\nss',
        note: 'line1\nline2',
        name: ''
      }
    ])
  })

  it('drops spaces and tabs after a closing quote', () => {
    const result = parseBrowserPasswordCsv(
      '"url" ,username,"password"\t\n"https://a.test" ,bob,"pw" \r\nhttps://b.test,carol,"x"  '
    )
    expect(result.rows.map(({ url, username, password }) => [url, username, password])).toEqual([
      ['https://a.test', 'bob', 'pw'],
      ['https://b.test', 'carol', 'x']
    ])
  })

  it.each([
    [
      'never closed',
      'url,username,password\nhttps://first.test,alice,complete\nhttps://second.test,bob,"secret\nhttps://third.test,carol,other'
    ],
    ['truncated at end of file', 'url,username,password\nhttps://second.test,bob,"secr'],
    [
      'closed by a later quoted field',
      'url,username,password\nhttps://second.test,bob,"secret\nhttps://third.test,carol,"other"'
    ],
    [
      'closed by a later fully quoted row',
      '"url","username","password"\n"https://second.test","bob","secret\n"https://third.test","carol","other"\n'
    ],
    [
      'multi-line and followed by text',
      'url,username,password\nhttps://a.test,bob,"pw\nmore"x\nhttps://b.test,carol,ok'
    ]
  ])('rejects the whole file when a quoted field is %s', (_case, csv) => {
    expect(parseBrowserPasswordCsv(csv)).toEqual({ rows: [], invalid: 0, error: 'malformed-csv' })
  })

  it('counts a one-line field with text after its closing quote as unreadable', () => {
    const result = parseBrowserPasswordCsv(
      'url,username,password\nhttps://a.test,alice,"pw"x\nhttps://b.test,bob,"pw" x,"note\nline"\r\nhttps://c.test,carol,ok'
    )
    expect(result.rows.map(({ url, username, password }) => [url, username, password])).toEqual([
      ['https://c.test', 'carol', 'ok']
    ])
    expect(result.invalid).toBe(2)
    expect(result.error).toBeUndefined()
  })
})

describe('parseBrowserPasswordCsv login name', () => {
  it('uses the Proton Pass email only in rows without a username', () => {
    const result = parseBrowserPasswordCsv(
      'type,name,url,autofillUrls,email,username,password,note,totp,createTime,modifyTime,vault\nlogin,A,https://a.test/,,alice@p.test,,pw1,,,1,1,Personal\nlogin,B,https://a.test/,,bob@p.test,,pw2,,,1,1,Personal\nlogin,C,https://a.test/,,carol@p.test,carol,pw3,,,1,1,Personal\nlogin,D,https://a.test/,,,dave,pw4,,,1,1,Personal'
    )
    expect(result.rows.map(({ username, password }) => [username, password])).toEqual([
      ['alice@p.test', 'pw1'],
      ['bob@p.test', 'pw2'],
      ['carol', 'pw3'],
      ['dave', 'pw4']
    ])
  })
})
