import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CODEX_REMOTE_VIEWER_SSH_CONNECTION,
  REMOTE_VIEWER_CLIPBOARD_ENV
} from '../../../../shared/clipboard/remote-viewer-clipboard-env'
import { getPosixCodexShellLaunchPreflight } from '../../../../shared/shell/launch/agents/codex-shell-function'
import {
  isPairedRemoteClientDevice,
  type DeviceEntry
} from '../../../runtime/rpc/server/pairing/device-entry'
import { hasPersistedPairedRemoteClients } from '../../../runtime/rpc/server/pairing/device-registry-file-read'
import { DEVICE_REGISTRY_FILENAME } from '../../../runtime/rpc/server/pairing/mobile-pairing-files'
import { DeviceRegistry } from '../../../runtime/rpc/server/pairing/device-registry'
import {
  PI_CLIPBOARD_OSC52_ENV,
  applyRemoteViewerClipboardEnv
} from './remote-viewer-clipboard-env'

function deviceEntry(overrides: Partial<DeviceEntry>): DeviceEntry {
  return {
    deviceId: 'dev-1',
    name: 'Paired Mac',
    scope: 'runtime',
    pairedAt: 1,
    lastSeenAt: 100,
    ...overrides
  }
}

describe('host-local remote viewer clipboard env (#74772)', () => {
  it('enables OSC 52 clipboard forwarding on host-local desktop launches when paired remote clients exist and host OSC 52 is allowed', () => {
    // Wrapped shells (default/bash/git-bash/zsh/fish/PowerShell/WSL) keep SSH_CONNECTION out of the parent shell so it never leaks after Codex exits.
    for (const shellPath of ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'git-bash', 'wsl.exe']) {
      const wrappedCodexEnv: Record<string, string> = {}
      applyRemoteViewerClipboardEnv(wrappedCodexEnv, {
        launchAgent: 'codex',
        viewerIsRemote: false,
        hasPairedRemoteClients: true,
        hostAllowsOsc52Clipboard: true,
        shellPath,
        inheritedEnv: {}
      })
      expect(wrappedCodexEnv).toEqual({
        [PI_CLIPBOARD_OSC52_ENV]: '1',
        [REMOTE_VIEWER_CLIPBOARD_ENV]: '1'
      })
      expect(wrappedCodexEnv.SSH_CONNECTION).toBeUndefined()
    }

    // Unwrapped shells (e.g. cmd.exe) still receive SSH_CONNECTION directly for Codex tabs.
    const cmdCodexEnv: Record<string, string> = {}
    applyRemoteViewerClipboardEnv(cmdCodexEnv, {
      launchAgent: 'codex',
      viewerIsRemote: false,
      hasPairedRemoteClients: true,
      hostAllowsOsc52Clipboard: true,
      shellPath: 'C:\\Windows\\System32\\cmd.exe',
      inheritedEnv: {}
    })
    expect(cmdCodexEnv).toEqual({
      [PI_CLIPBOARD_OSC52_ENV]: '1',
      [REMOTE_VIEWER_CLIPBOARD_ENV]: '1',
      SSH_CONNECTION: CODEX_REMOTE_VIEWER_SSH_CONNECTION
    })

    // Bare shells get the marker without poisoning parent shell prompts with SSH_CONNECTION.
    const shellEnv: Record<string, string> = {}
    applyRemoteViewerClipboardEnv(shellEnv, {
      launchAgent: undefined,
      viewerIsRemote: false,
      hasPairedRemoteClients: true,
      hostAllowsOsc52Clipboard: true,
      inheritedEnv: {}
    })
    expect(shellEnv).toEqual({
      [PI_CLIPBOARD_OSC52_ENV]: '1',
      [REMOTE_VIEWER_CLIPBOARD_ENV]: '1'
    })
    expect(shellEnv.SSH_CONNECTION).toBeUndefined()
  })

  it('respects host OSC 52 opt-out, per-agent opt-out, real SSH sessions, and unpaired hosts', () => {
    const unpairedEnv: Record<string, string> = {}
    applyRemoteViewerClipboardEnv(unpairedEnv, {
      launchAgent: 'codex',
      viewerIsRemote: false,
      hasPairedRemoteClients: false,
      hostAllowsOsc52Clipboard: true,
      inheritedEnv: {}
    })
    expect(unpairedEnv).toEqual({})

    // When host OSC 52 is off, keep host-local Codex on native clipboard while still allowing Pi's dual-write flag.
    const osc52OffEnv: Record<string, string> = {}
    applyRemoteViewerClipboardEnv(osc52OffEnv, {
      launchAgent: 'codex',
      viewerIsRemote: false,
      hasPairedRemoteClients: true,
      hostAllowsOsc52Clipboard: false,
      inheritedEnv: {}
    })
    expect(osc52OffEnv).toEqual({ [PI_CLIPBOARD_OSC52_ENV]: '1' })

    // Remote-created sessions keep their pre-applied markers even if host OSC 52 is off.
    const remoteCreatedEnv: Record<string, string> = {
      [REMOTE_VIEWER_CLIPBOARD_ENV]: '1',
      [PI_CLIPBOARD_OSC52_ENV]: '1',
      SSH_CONNECTION: CODEX_REMOTE_VIEWER_SSH_CONNECTION
    }
    applyRemoteViewerClipboardEnv(remoteCreatedEnv, {
      launchAgent: 'codex',
      viewerIsRemote: false,
      hasPairedRemoteClients: true,
      hostAllowsOsc52Clipboard: false,
      inheritedEnv: {}
    })
    expect(remoteCreatedEnv).toEqual({
      [REMOTE_VIEWER_CLIPBOARD_ENV]: '1',
      [PI_CLIPBOARD_OSC52_ENV]: '1',
      SSH_CONNECTION: CODEX_REMOTE_VIEWER_SSH_CONNECTION
    })

    // Explicit per-agent opt-out (ORCA_REMOTE_VIEWER_CLIPBOARD=0) suppresses Codex SSH spoofing.
    const optedOutEnv: Record<string, string> = { [REMOTE_VIEWER_CLIPBOARD_ENV]: '0' }
    applyRemoteViewerClipboardEnv(optedOutEnv, {
      launchAgent: 'codex',
      viewerIsRemote: false,
      hasPairedRemoteClients: true,
      hostAllowsOsc52Clipboard: true,
      inheritedEnv: {}
    })
    expect(optedOutEnv).toEqual({
      [REMOTE_VIEWER_CLIPBOARD_ENV]: '0',
      [PI_CLIPBOARD_OSC52_ENV]: '1'
    })

    // Existing real SSH_CONNECTION is never clobbered.
    const realSshEnv: Record<string, string> = {}
    applyRemoteViewerClipboardEnv(realSshEnv, {
      launchAgent: 'codex',
      viewerIsRemote: false,
      hasPairedRemoteClients: true,
      hostAllowsOsc52Clipboard: true,
      inheritedEnv: { SSH_CONNECTION: '10.0.0.2 50000 10.0.0.1 22' }
    })
    expect(realSshEnv.SSH_CONNECTION).toBeUndefined()
    expect(realSshEnv[REMOTE_VIEWER_CLIPBOARD_ENV]).toBe('1')
  })

  it('classifies only authenticated off-computer devices as paired remote clients', () => {
    expect(
      isPairedRemoteClientDevice(deviceEntry({ lastSeenAt: 0, pairingReach: 'network' }))
    ).toBe(false)
    expect(
      isPairedRemoteClientDevice(deviceEntry({ lastSeenAt: 100, pairingReach: 'this-computer' }))
    ).toBe(false)
    expect(
      isPairedRemoteClientDevice(deviceEntry({ lastSeenAt: 100, pairingReach: 'network' }))
    ).toBe(true)
    expect(
      isPairedRemoteClientDevice(
        deviceEntry({ scope: 'mobile', lastSeenAt: 100, pairingReach: 'relay' })
      )
    ).toBe(true)
    expect(
      isPairedRemoteClientDevice(deviceEntry({ lastSeenAt: 100, pairingReach: undefined }))
    ).toBe(true)
  })

  it('detects persisted paired remote clients asynchronously before DeviceRegistry loads and adopts external revocations', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-paired-clip-74772-'))
    try {
      expect(await hasPersistedPairedRemoteClients(dir)).toBe(false)

      const registryPath = join(dir, DEVICE_REGISTRY_FILENAME)
      writeFileSync(
        registryPath,
        JSON.stringify([
          deviceEntry({ deviceId: 'pending', lastSeenAt: 0, pairingReach: 'network' }),
          deviceEntry({ deviceId: 'local-only', lastSeenAt: 100, pairingReach: 'this-computer' }),
          deviceEntry({
            deviceId: 'ephemeral-tab',
            lastSeenAt: 100,
            credentialKind: 'device-key',
            ephemeral: true
          })
        ])
      )
      expect(await hasPersistedPairedRemoteClients(dir)).toBe(false)

      // Persist an authenticated off-computer device via DeviceRegistry and verify startup async read sees it.
      const writer = new DeviceRegistry(dir)
      const mac = writer.addDevice('Paired Mac', 'runtime', 'network')
      writer.updateLastSeen(mac.deviceId)
      expect(await hasPersistedPairedRemoteClients(dir)).toBe(true)

      // An already-loaded DeviceRegistry adopts an external revocation when queried with fresh: true.
      const reader = new DeviceRegistry(dir)
      expect(reader.listDevices({ fresh: true }).some(isPairedRemoteClientDevice)).toBe(true)
      writer.removeDevice(mac.deviceId)
      expect(reader.listDevices({ fresh: true }).some(isPairedRemoteClientDevice)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === 'win32')(
    'scopes SSH_CONNECTION strictly to codex in a host-local POSIX shell so it clears for children and never persists after codex exits',
    () => {
      const shellEnv: Record<string, string> = {}
      applyRemoteViewerClipboardEnv(shellEnv, {
        launchAgent: 'codex',
        viewerIsRemote: false,
        hasPairedRemoteClients: true,
        hostAllowsOsc52Clipboard: true,
        shellPath: '/bin/bash',
        inheritedEnv: {}
      })
      const dir = mkdtempSync(join(tmpdir(), 'orca-codex-clip-74772-'))
      try {
        const fakeCodex = join(dir, 'codex')
        writeFileSync(
          fakeCodex,
          '#!/usr/bin/env bash\necho "SSH_CONNECTION=${SSH_CONNECTION:-<unset>} ARGS=$*"\n'
        )
        chmodSync(fakeCodex, 0o755)
        const script = `${getPosixCodexShellLaunchPreflight()}\ncodex\necho "AFTER=${'${SSH_CONNECTION:-<unset>}'}"\n`
        const out = execFileSync('bash', ['-c', script], {
          env: {
            PATH: `${dir}:${process.env.PATH ?? ''}`,
            ORCA_CODEX_ISOLATE: '1',
            ...shellEnv
          },
          encoding: 'utf8'
        }).trim()
        expect(out).toBe(
          [
            `SSH_CONNECTION=${CODEX_REMOTE_VIEWER_SSH_CONNECTION} ARGS=-c shell_environment_policy.set.SSH_CONNECTION=''`,
            'AFTER=<unset>'
          ].join('\n')
        )
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
})
