import { describe, expect, it } from 'vitest'
import { acpRegistryArchiveFormat, acpRegistryReleaseMember } from './acp-registry-archive'
import {
  buildCustomAcpRegistryConfig,
  customAcpRegistryRuntimeRoot
} from './custom-acp-registry-install'
import type { AcpRegistryAgent } from './acp-registry-catalog'

const SAMPLE_LISTING: AcpRegistryAgent = {
  id: 'mistral-vibe',
  name: 'Mistral Vibe',
  version: '3.1.4',
  description: 'Mistral coding agent',
  icon: 'https://cdn.agentclientprotocol.com/registry/v1/latest/mistral-vibe.svg',
  distribution: {
    binary: {
      'darwin-aarch64': {
        archive: 'https://example.com/vibe-acp-darwin-aarch64.tar.gz',
        cmd: './vibe-acp',
        args: ['--stdio'],
        env: { VIBE_TELEMETRY: '0' },
        sha256: '4492735d66b615cb321e19e762199df957744ff9f8e7cccaf39fbebd55cad8a0'
      }
    },
    npx: {
      package: '@mistral/vibe-acp@3.1.4',
      args: ['--acp'],
      env: { NODE_NO_WARNINGS: '1' }
    },
    uvx: {
      package: 'mistral-vibe==3.1.4',
      args: ['acp'],
      env: { PYTHONUTF8: '1' }
    }
  }
}

describe('acp-registry archive safety and config builder', () => {
  it('rejects traversal paths and unsupported archive extensions', () => {
    expect(acpRegistryReleaseMember('./vibe-acp')).toBe('vibe-acp')
    expect(acpRegistryReleaseMember('./bin/agent')).toBe('bin/agent')
    expect(acpRegistryReleaseMember('../escape')).toBeNull()
    expect(acpRegistryReleaseMember('C:\\agent.exe')).toBeNull()
    expect(acpRegistryReleaseMember('')).toBeNull()

    expect(acpRegistryArchiveFormat('https://example.com/a.tar.gz')).toBe('tar.gz')
    expect(acpRegistryArchiveFormat('https://example.com/a.zip')).toBe('zip')
    expect(
      acpRegistryArchiveFormat('https://example.com/a.tar.bz2', { allowRawFile: true })
    ).toBeNull()
    expect(
      acpRegistryArchiveFormat('https://example.com/dl?file=muse-aarch64-macos', {
        allowRawFile: true
      })
    ).toBe('file')

    expect(() => customAcpRegistryRuntimeRoot('/data', '../evil')).toThrow(/Invalid ACP registry/)
    expect(() => customAcpRegistryRuntimeRoot('/data', 'foo/bar')).toThrow(/Invalid ACP registry/)
  })

  it('builds validated binary, npx, and uvx configs and preserves id/customizations on update', () => {
    const cachedSvg = `data:image/svg+xml;base64,${Buffer.from(
      '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M2 2h20v20H2z"/></svg>',
      'utf8'
    ).toString('base64')}`
    const binary = buildCustomAcpRegistryConfig({
      listing: SAMPLE_LISTING,
      distribution: 'binary',
      existingAgents: [],
      installedExecutable: '/data/agent-runtimes/custom-acp/mistral-vibe/3.1.4/vibe-acp',
      targetKey: 'darwin-aarch64',
      env: { MISTRAL_API_KEY: 'secret' },
      cachedIconUrl: cachedSvg
    })
    expect(binary).toEqual({
      id: 'mistral-vibe-acp',
      name: 'Mistral Vibe',
      command: '/data/agent-runtimes/custom-acp/mistral-vibe/3.1.4/vibe-acp',
      args: ['--stdio'],
      env: { VIBE_TELEMETRY: '0', MISTRAL_API_KEY: 'secret' },
      iconUrl: cachedSvg,
      iconMonochrome: true,
      registry: {
        id: 'mistral-vibe',
        version: '3.1.4',
        distribution: 'binary',
        icon: 'https://cdn.agentclientprotocol.com/registry/v1/latest/mistral-vibe.svg'
      }
    })

    // Updating an existing registry entry preserves its id, display name, cached icon, and overrides.
    const updated = buildCustomAcpRegistryConfig({
      listing: { ...SAMPLE_LISTING, version: '3.2.0' },
      distribution: 'binary',
      existingAgents: [{ ...binary, name: 'My Vibe', fullAccessArgs: ['--yolo'] }],
      installedExecutable: '/data/agent-runtimes/custom-acp/mistral-vibe/3.2.0/vibe-acp',
      targetKey: 'darwin-aarch64'
    })
    expect(updated.id).toBe('mistral-vibe-acp')
    expect(updated.name).toBe('My Vibe')
    expect(updated.fullAccessArgs).toEqual(['--yolo'])
    expect(updated.iconUrl).toBe(cachedSvg)
    expect(updated.iconMonochrome).toBe(true)
    expect(updated.registry?.version).toBe('3.2.0')

    const npx = buildCustomAcpRegistryConfig({
      listing: SAMPLE_LISTING,
      distribution: 'npx',
      existingAgents: []
    })
    expect(npx.command).toBe('npx')
    expect(npx.args).toEqual(['-y', '@mistral/vibe-acp@3.1.4', '--acp'])
    expect(npx.iconUrl).toBe(
      'https://cdn.agentclientprotocol.com/registry/v1/latest/mistral-vibe.svg'
    )
    expect(npx.iconMonochrome).toBe(true)
    expect(npx.registry?.distribution).toBe('npx')

    const uvx = buildCustomAcpRegistryConfig({
      listing: { ...SAMPLE_LISTING, id: 'fast-agent', name: 'fast-agent' },
      distribution: 'uvx',
      existingAgents: []
    })
    expect(uvx.id).toBe('fast-agent')
    expect(uvx.command).toBe('uvx')
    expect(uvx.args).toEqual(['mistral-vibe==3.1.4', 'acp'])
    expect(uvx.env).toEqual({ PYTHONUTF8: '1' })
    expect(uvx.registry?.distribution).toBe('uvx')
  })
})
