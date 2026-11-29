import { describe, expect, it } from 'vitest'
import { renderServeService, serveServiceArgs } from './serve-service-unit'

const base = {
  homeDir: '/home/me',
  command: '/home/me/.local/bin/kairo',
  userDataPath: '/home/me/.config/Kairo',
  defaultUserDataPath: '/home/me/.config/Kairo',
  path: '/home/me/.local/bin:/usr/bin',
  port: '6767'
}

describe('serve service identity', () => {
  it('registers a Kairo systemd unit, never Orca’s', () => {
    const spec = renderServeService({ ...base, platform: 'linux' })
    expect(spec.name).toBe('kairo-serve.service')
    expect(spec.unitPath).toBe('/home/me/.config/systemd/user/kairo-serve.service')
    expect(spec.content).toContain('Description=Kairo server (kairo serve --supervise)')
    expect(spec.content).toContain(
      'ExecStart=/home/me/.local/bin/kairo serve --supervise --no-pairing'
    )
    expect(spec.content).toContain('ORCA_USER_DATA_PATH=/home/me/.config/Kairo')
    expect(spec.content).not.toContain('orca-serve')
  })

  it('registers a Kairo launchd label and log, never Orca’s', () => {
    const spec = renderServeService({ ...base, platform: 'darwin' })
    expect(spec.name).toBe('io.saelix.kairo.serve')
    expect(spec.unitPath).toBe('/home/me/Library/LaunchAgents/io.saelix.kairo.serve.plist')
    expect(spec.logPath).toBe('/home/me/Library/Logs/Kairo/io.saelix.kairo.serve.log')
    expect(spec.content).not.toContain('com.stablyai.orca')
  })

  it('suffixes non-default profiles so two profiles never share one service', () => {
    const linux = renderServeService({
      ...base,
      platform: 'linux',
      userDataPath: '/home/me/.config/Kairo-other'
    })
    const darwin = renderServeService({
      ...base,
      platform: 'darwin',
      userDataPath: '/home/me/.config/Kairo-other'
    })
    expect(linux.name).toMatch(/^kairo-serve-[a-f0-9]{8}\.service$/)
    expect(darwin.name).toMatch(/^io\.saelix\.kairo\.serve\.[a-f0-9]{8}$/)
    expect(linux.name).not.toBe('kairo-serve.service')
  })

  it('keeps the supervised serve contract unchanged', () => {
    expect(serveServiceArgs({ port: '6767' })).toEqual([
      'serve',
      '--supervise',
      '--no-pairing',
      '--port',
      '6767'
    ])
  })
})
