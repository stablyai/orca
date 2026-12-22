import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getLocalCodexTrustConfigFiles } from './codex-home-paths'
import {
  hasCustomCodexHomeOverride,
  hasCustomCodexHomeOverrideForLaunch
} from './codex-real-home-path'

const originalCodexHome = process.env.CODEX_HOME
const originalOrcaCodexHome = process.env.ORCA_CODEX_HOME

afterEach(() => {
  if (originalCodexHome === undefined) {
    delete process.env.CODEX_HOME
  } else {
    process.env.CODEX_HOME = originalCodexHome
  }
  if (originalOrcaCodexHome === undefined) {
    delete process.env.ORCA_CODEX_HOME
  } else {
    process.env.ORCA_CODEX_HOME = originalOrcaCodexHome
  }
})

describe('Codex custom home override Windows env case sensitivity', () => {
  const customHome = join(tmpdir(), 'orca-custom-codex-home')

  it('reads CODEX_HOME and ORCA_CODEX_HOME case-insensitively on win32', () => {
    expect(hasCustomCodexHomeOverride({ codex_home: customHome }, 'win32')).toBe(true)
    expect(
      hasCustomCodexHomeOverride({ codex_home: customHome, orca_codex_home: customHome }, 'win32')
    ).toBe(false)
    expect(hasCustomCodexHomeOverride({ codex_home: customHome }, 'linux')).toBe(false)
    expect(
      hasCustomCodexHomeOverride(
        { CODEX_HOME: customHome, orca_codex_home: customHome, ORCA_CODEX_HOME: undefined },
        'win32'
      )
    ).toBe(true)
  })

  it('reads case-varied launch env overrides and explicit clears on win32', () => {
    delete process.env.CODEX_HOME
    delete process.env.ORCA_CODEX_HOME
    expect(
      hasCustomCodexHomeOverrideForLaunch(
        { codex_home: customHome, USERPROFILE: undefined },
        'win32'
      )
    ).toBe(true)
    expect(
      hasCustomCodexHomeOverrideForLaunch({ codex_home: customHome, HOME: undefined }, 'linux')
    ).toBe(false)

    process.env.CODEX_HOME = customHome
    expect(
      hasCustomCodexHomeOverrideForLaunch(
        { codex_home: undefined, USERPROFILE: undefined },
        'win32'
      )
    ).toBe(false)
  })
})

describe('Codex launch source admission', () => {
  it.skipIf(process.platform === 'win32')(
    'ignores unused login files but rejects a cached unset-source change',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-launch-precedence-'))
      try {
        delete process.env.ORCA_CODEX_HOME
        process.env.CODEX_HOME = '/source-a'
        writeFileSync(join(root, '.bash_profile'), 'export CODEX_HOME=/source-a\n')
        writeFileSync(join(root, '.profile'), 'export CODEX_HOME=/unused\n')
        expect(hasCustomCodexHomeOverrideForLaunch({ HOME: root, SHELL: '/bin/bash' })).toBe(true)
        const next = join(root, 'next')
        mkdirSync(next)
        delete process.env.CODEX_HOME
        writeFileSync(join(next, '.bash_profile'), 'export CODEX_HOME="${CODEX_HOME-/custom}"\n')
        expect(
          hasCustomCodexHomeOverrideForLaunch({ HOME: next, SHELL: '/bin/bash', CODEX_HOME: '' })
        ).toBe(false)
        expect(() =>
          hasCustomCodexHomeOverrideForLaunch({ HOME: next, SHELL: '/bin/bash' })
        ).toThrow('Launch CODEX_HOME differs from Orca’s')
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'refuses a shell-only source change while respecting an inherited conditional default',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-shell-codex-home-'))
      try {
        delete process.env.ORCA_CODEX_HOME
        process.env.CODEX_HOME = join(root, 'source-a')
        const launch = { HOME: root, SHELL: '/bin/bash' }
        writeFileSync(join(root, '.bash_profile'), `export CODEX_HOME="${root}/source-b"\n`)
        expect(() => hasCustomCodexHomeOverrideForLaunch(launch)).toThrow(
          'Launch CODEX_HOME differs from Orca’s'
        )
        const conditionalHome = join(root, 'conditional')
        mkdirSync(conditionalHome)
        writeFileSync(
          join(conditionalHome, '.bash_profile'),
          'export CODEX_HOME="${CODEX_HOME:-$HOME/source-b}"\n'
        )
        expect(() =>
          hasCustomCodexHomeOverrideForLaunch({ ...launch, HOME: conditionalHome })
        ).not.toThrow()
        expect(() =>
          hasCustomCodexHomeOverrideForLaunch({
            ...launch,
            HOME: conditionalHome,
            CODEX_HOME: undefined
          })
        ).toThrow('Launch CODEX_HOME differs from Orca’s')
        expect(() =>
          hasCustomCodexHomeOverrideForLaunch({ ...launch, HOME: conditionalHome, CODEX_HOME: '' })
        ).toThrow('Launch CODEX_HOME differs from Orca’s')
        for (const [index, assignment] of ['export CODEX_HOME=', 'unset CODEX_HOME'].entries()) {
          const clearedHome = join(root, `clear-${index}`)
          mkdirSync(clearedHome)
          writeFileSync(join(clearedHome, '.bash_profile'), `${assignment}\n`)
          expect(() =>
            hasCustomCodexHomeOverrideForLaunch({ ...launch, HOME: clearedHome })
          ).toThrow('Launch CODEX_HOME differs from Orca’s')
        }
        process.env.CODEX_HOME = join(root, 'source-b')
        expect(() => hasCustomCodexHomeOverrideForLaunch(launch)).not.toThrow()
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'refuses simulated Windows profile changes, clears and dynamic choices',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-profile-codex-home-'))
      try {
        delete process.env.ORCA_CODEX_HOME
        process.env.CODEX_HOME = join(root, 'source-a')
        const profile = join(root, 'Documents', 'PowerShell')
        mkdirSync(profile, { recursive: true })
        writeFileSync(join(profile, 'profile.ps1'), `$env:CODEX_HOME = '${root}/source-b'\n`)
        expect(() =>
          hasCustomCodexHomeOverrideForLaunch(
            { userprofile: root, codex_home: process.env.CODEX_HOME },
            'win32'
          )
        ).toThrow('Launch CODEX_HOME differs from Orca’s')
        const dynamicHome = join(root, 'dynamic')
        const dynamicProfile = join(dynamicHome, 'Documents', 'WindowsPowerShell')
        mkdirSync(dynamicProfile, { recursive: true })
        writeFileSync(join(dynamicProfile, 'profile.ps1'), '$env:CODEX_HOME = (Get-CodexHome)\n')
        expect(() =>
          hasCustomCodexHomeOverrideForLaunch({ USERPROFILE: dynamicHome }, 'win32')
        ).toThrow('Launch CODEX_HOME differs from Orca’s')
        const matchingHome = join(root, 'matching')
        const matchingProfile = join(matchingHome, 'Documents', 'PowerShell')
        mkdirSync(matchingProfile, { recursive: true })
        writeFileSync(
          join(matchingProfile, 'profile.ps1'),
          `$env:CODEX_HOME = '${join(root, 'source-a').toUpperCase()}'\n`
        )
        expect(() =>
          hasCustomCodexHomeOverrideForLaunch({ USERPROFILE: matchingHome }, 'win32')
        ).not.toThrow()
        const clearedHome = join(root, 'cleared')
        const clearedProfile = join(clearedHome, 'Documents', 'PowerShell')
        mkdirSync(clearedProfile, { recursive: true })
        writeFileSync(join(clearedProfile, 'profile.ps1'), '$env:CODEX_HOME = $null\n')
        expect(() =>
          hasCustomCodexHomeOverrideForLaunch({ USERPROFILE: clearedHome }, 'win32')
        ).toThrow('Launch CODEX_HOME differs from Orca’s')
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'accepts a profile that explicitly selects the default home',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-default-codex-home-'))
      try {
        delete process.env.CODEX_HOME
        delete process.env.ORCA_CODEX_HOME
        writeFileSync(
          join(root, '.bash_profile'),
          `export CODEX_HOME="${join(homedir(), '.codex')}"\n`
        )
        expect(() =>
          hasCustomCodexHomeOverrideForLaunch({ HOME: root, SHELL: '/bin/bash' })
        ).not.toThrow()
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )
})

it('pre-trusts the launch home without granting trust to an unrelated inherited home', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-trust-home-'))
  try {
    vi.stubEnv('ORCA_USER_DATA_PATH', root)
    vi.stubEnv('CODEX_HOME', join(root, 'parent'))
    const env = { CODEX_HOME: join(root, '.codex') }
    const files = getLocalCodexTrustConfigFiles(root, env)
    expect(files).toContain(join(root, '.codex', 'config.toml'))
    expect(files).not.toContain(join(root, 'parent', 'config.toml'))
    const managed = getLocalCodexTrustConfigFiles(root, process.env, join(root, 'managed'))
    expect(managed).toContain(join(root, 'managed', 'config.toml'))
    expect(managed).not.toContain(join(root, 'parent', 'config.toml'))
  } finally {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
})
