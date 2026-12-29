import { describe, expect, it } from 'vitest'
import {
  parsePinnedNpxPackageSpec,
  parsePinnedUvxPackageSpec,
  resolveNpmPackageBinName,
  uvPackageCommandCandidates
} from './acp-registry-managed-package'

describe('acp-registry-managed-package', () => {
  it('accepts exact pinned npx and uvx specs and rejects unpinned or range specs', () => {
    expect(parsePinnedNpxPackageSpec('@zed-industries/claude-agent-acp@0.114.0')).toEqual({
      name: '@zed-industries/claude-agent-acp',
      version: '0.114.0'
    })
    expect(parsePinnedNpxPackageSpec('pi-acp@v0.0.35-beta.1')).toEqual({
      name: 'pi-acp',
      version: '0.0.35-beta.1'
    })
    expect(parsePinnedNpxPackageSpec('pi-acp@latest')).toBeNull()
    expect(parsePinnedNpxPackageSpec('pi-acp@^1.0.0')).toBeNull()
    expect(parsePinnedNpxPackageSpec('pi-acp')).toBeNull()

    expect(parsePinnedUvxPackageSpec('fast-agent-acp==0.10.66')).toEqual({
      name: 'fast-agent-acp',
      version: '0.10.66'
    })
    expect(parsePinnedUvxPackageSpec('fast-agent-acp@0.10.66')).toEqual({
      name: 'fast-agent-acp',
      version: '0.10.66'
    })
    expect(parsePinnedUvxPackageSpec('fast-agent-acp>=0.10.0')).toBeNull()
  })

  it('resolves npm bin names and uv command candidates deterministically', () => {
    expect(resolveNpmPackageBinName('pi-acp', 'pi-acp', './bin/pi-acp.js')).toBe('pi-acp')
    expect(
      resolveNpmPackageBinName('qoder', '@qoder-ai/qodercli', {
        qodercli: './bin/qodercli.js',
        helper: './bin/helper.js'
      })
    ).toBe('qodercli')
    expect(resolveNpmPackageBinName('bad', 'pkg', { '../escape': './x.js' })).toBeNull()
    expect(uvPackageCommandCandidates('fast-agent', 'fast-agent-acp')).toEqual([
      'fast-agent',
      'fast-agent-acp'
    ])
  })
})
