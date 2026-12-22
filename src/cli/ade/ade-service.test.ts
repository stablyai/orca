import { describe, expect, it } from 'vitest'
import { renderAdeSystemdUnit } from './ade-service'

describe('Persistant ADE service unit', () => {
  it('renders a separate supervised service with resource limits', () => {
    const rendered = renderAdeSystemdUnit({
      homeDir: '/home/alice',
      systemdUnitDir: '/home/alice/.config/systemd/user',
      command: '/opt/orca/orca',
      port: 6810
    })
    expect(rendered.unitPath).toBe('/home/alice/.config/systemd/user/persistant-ade.service')
    expect(rendered.content).toContain(
      'ExecStart=/opt/orca/orca serve --supervise --no-pairing --port 6810 --bind 127.0.0.1 --refuse-public'
    )
    expect(rendered.content).toContain('ORCA_USER_DATA=/home/alice/.persistant-ade/data')
    expect(rendered.content).toContain(
      'CODEX_HOME=/home/alice/.persistant-ade/provider-home/.codex'
    )
    expect(rendered.content).toContain('MemoryMax=8G')
    expect(rendered.content).toContain('TasksMax=1024')
  })

  it('renders direct orcad mode for a headless Linux server', () => {
    const rendered = renderAdeSystemdUnit({
      homeDir: '/home/alice',
      systemdUnitDir: '/home/alice/.config/systemd/user',
      command: '/home/alice/.persistant-ade/runtime/runtimes/node-a/bin/node',
      entry: '/home/alice/.persistant-ade/runtime/orcad/orcad.js'
    })
    expect(rendered.content).toContain(
      'ExecStart=/home/alice/.persistant-ade/runtime/runtimes/node-a/bin/node /home/alice/.persistant-ade/runtime/orcad/orcad.js --json --no-pairing --port 6810 --bind 127.0.0.1'
    )
    expect(rendered.content).not.toContain(' serve --supervise')
  })

  it('enables pairing only when explicitly requested', () => {
    const rendered = renderAdeSystemdUnit({
      homeDir: '/home/alice',
      systemdUnitDir: '/home/alice/.config/systemd/user',
      command: '/home/alice/.persistant-ade/runtime/runtimes/node-a/bin/node',
      entry: '/home/alice/.persistant-ade/runtime/orcad/orcad.js',
      pairing: true,
      pairingAddress: '127.0.0.1'
    })
    expect(rendered.content).toContain('--pairing-address 127.0.0.1')
    expect(rendered.content).not.toContain('--no-pairing')
  })

  it('rejects a command sourced from an official Orca runtime', () => {
    expect(() =>
      renderAdeSystemdUnit({
        homeDir: '/home/alice',
        systemdUnitDir: '/home/alice/.config/systemd/user',
        command: '/home/alice/.orca-remote/runtimes/node/bin/node',
        entry: '/home/alice/.persistant-ade/runtime/orcad/orcad.js'
      })
    ).toThrow(/official Orca directory/)
  })
})
