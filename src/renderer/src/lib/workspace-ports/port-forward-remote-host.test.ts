import { describe, expect, it } from 'vitest'
import { portForwardKey, portForwardRemoteHost } from './port-forward-remote-host'

describe('portForwardRemoteHost', () => {
  // The forward dialog stores the typed spelling; a kernel scan reports numeric binds.
  it('folds loopback spellings so a typed forward matches the scanned listener', () => {
    expect(portForwardRemoteHost('LOCALHOST')).toBe('localhost')
    expect(portForwardRemoteHost('LocalHost.')).toBe('localhost')
    expect(portForwardRemoteHost('[::1]')).toBe('localhost')
    expect(portForwardRemoteHost('::1')).toBe('localhost')
    expect(portForwardRemoteHost('0.0.0.0')).toBe('localhost')
    expect(portForwardRemoteHost('')).toBe('localhost')
    expect(portForwardRemoteHost(undefined)).toBe('localhost')
  })

  it('keeps non-loopback hosts, folded for DNS case-insensitivity', () => {
    expect(portForwardRemoteHost('DEV.Box')).toBe('dev.box')
    expect(portForwardRemoteHost('127.0.0.2')).toBe('127.0.0.2')
  })
})

describe('portForwardKey', () => {
  it('keys a bracketed or upper-case loopback forward like the plain one', () => {
    expect(portForwardKey('[::1]', 3000)).toBe(portForwardKey('::1', 3000))
    expect(portForwardKey('LOCALHOST', 3000)).toBe(portForwardKey('localhost', 3000))
    expect(portForwardKey('localhost.', 3000)).toBe(portForwardKey('127.0.0.1', 3000))
  })
})
