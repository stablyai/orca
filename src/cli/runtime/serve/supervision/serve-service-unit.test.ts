import { describe, expect, it } from 'vitest'
import { renderServeService, systemdQuote, systemdQuoteEnvironment } from './serve-service-unit'

describe('systemd unit quoting', () => {
  it('doubles $ and % and quotes empty strings for ExecStart arguments', () => {
    expect(systemdQuote('')).toBe('""')
    expect(systemdQuote('plain')).toBe('plain')
    expect(systemdQuote('/home/user/$bin/orca')).toBe('"/home/user/$$bin/orca"')
    expect(systemdQuote('wss://host.example/${room}%20id')).toBe(
      '"wss://host.example/$${room}%%20id"'
    )
    expect(systemdQuote('a\\b"c')).toBe('"a\\\\b\\"c"')
  })

  it('doubles % without doubling $ in Environment entries', () => {
    expect(systemdQuoteEnvironment('ORCA_USER_DATA_PATH=/home/$user/100%/orca')).toBe(
      '"ORCA_USER_DATA_PATH=/home/$user/100%%/orca"'
    )
    expect(systemdQuoteEnvironment('PATH=/usr/local/bin:/usr/bin')).toBe(
      'PATH=/usr/local/bin:/usr/bin'
    )
  })

  it('rejects newlines and NUL bytes in systemd unit values', () => {
    for (const bad of ['a\nb', 'a\rb', 'a\0b']) {
      expect(() => systemdQuote(bad)).toThrow('newlines or NUL')
      expect(() => systemdQuoteEnvironment(`KEY=${bad}`)).toThrow('newlines or NUL')
    }
    expect(() =>
      renderServeService({
        platform: 'linux',
        homeDir: '/home/demo',
        systemdUnitDir: '/home/demo/.config/systemd/user',
        command: '/usr/bin/orca',
        userDataPath: '/home/demo/.config/orca',
        defaultUserDataPath: '/home/demo/.config/orca',
        path: '/usr/bin',
        pairingAddress: 'wss://host.example\nExecStartPre=/usr/bin/id'
      })
    ).toThrow('newlines or NUL')
  })

  it('keeps ExecStart $ doubled while leaving Environment $ literal in rendered units', () => {
    const unit = renderServeService({
      platform: 'linux',
      homeDir: '/home/demo',
      systemdUnitDir: '/home/demo/.config/systemd/user',
      command: '/home/demo/$bin/orca',
      userDataPath: '/home/demo/$data/orca',
      defaultUserDataPath: '/home/demo/.config/orca',
      path: '/usr/local/bin:/usr/bin',
      pairingAddress: 'wss://host.example/$room'
    })
    expect(unit.content).toContain(
      'ExecStart="/home/demo/$$bin/orca" serve --supervise --no-pairing --pairing-address "wss://host.example/$$room"'
    )
    expect(unit.content).toContain('Environment="ORCA_USER_DATA_PATH=/home/demo/$data/orca"')
  })
})
