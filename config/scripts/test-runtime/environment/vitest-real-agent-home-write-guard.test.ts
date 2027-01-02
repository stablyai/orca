import { existsSync, mkdirSync, promises as fsPromises, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  collectFootprintCandidates,
  STARTUP_WATCHED_VARS
} from '../../../../src/main/agent-hooks/installation/local-agent-hook-footprint-candidates'
import { SKILL_INSTALL_PROVIDERS } from '../../../../src/shared/skills/installation/skill-install-providers'
import {
  gajaeCodeConfigGuardRoots,
  INHERITED_STATE_ENV,
  takeRealAgentHomeWriteViolations
} from './vitest-real-agent-home-write-guard'

const PROBE_NAME = '.orca-guard-probe-never-written'

afterEach(() => {
  takeRealAgentHomeWriteViolations()
})

it('guards every folder Orca installs hooks or skills into and clears every override variable', () => {
  const home = homedir()
  const { fileProbes, directoryProbes } = collectFootprintCandidates(home, {}, process.platform)
  const targetDirs = new Set([
    ...fileProbes.map((probe) => dirname(probe.path)),
    ...directoryProbes.map((probe) => probe.path),
    join(home, '.agents', 'skills'),
    ...SKILL_INSTALL_PROVIDERS.flatMap((provider) =>
      provider.globalSegments ? [join(home, ...provider.globalSegments)] : []
    )
  ])
  const unguarded: string[] = []
  for (const dir of targetDirs) {
    const probe = join(dir, PROBE_NAME)
    try {
      writeFileSync(probe, '')
      unguarded.push(dir)
    } catch (error) {
      if (!String(error).includes('[vitest real-agent-home guard]')) {
        unguarded.push(dir)
      }
    } finally {
      if (existsSync(probe)) {
        rmSync(probe, { force: true })
      }
    }
  }
  expect(unguarded).toEqual([])
  expect(
    STARTUP_WATCHED_VARS.filter(
      (name) => name !== 'HOME' && name !== 'ZDOTDIR' && !INHERITED_STATE_ENV.includes(name)
    )
  ).toEqual([])
})

it('captures a renamed GJC config root before clearing GJC_CONFIG_DIR', () => {
  expect(
    gajaeCodeConfigGuardRoots({ GJC_CONFIG_DIR: '.gjc-nightly' }, ['/home/dev'], 'linux')
  ).toEqual(['/home/dev/.gjc-nightly/agent'])
  expect(INHERITED_STATE_ENV).toContain('GJC_CONFIG_DIR')
})

it('refuses a real-home write before anything is written while allowing temp homes', async () => {
  const probe = join(homedir(), '.pi', 'agent', 'extensions', PROBE_NAME)
  try {
    expect(() => writeFileSync(probe, 'blocked')).toThrow(/\[vitest real-agent-home guard\]/)
    await expect(fsPromises.writeFile(probe, 'blocked')).rejects.toThrow(
      /\[vitest real-agent-home guard\]/
    )
    expect(() => mkdirSync(probe, { recursive: true })).toThrow(/\[vitest real-agent-home guard\]/)
    expect(existsSync(probe)).toBe(false)
    expect(takeRealAgentHomeWriteViolations().length).toBeGreaterThanOrEqual(3)
  } finally {
    if (existsSync(probe)) {
      rmSync(probe, { recursive: true, force: true })
    }
  }

  const allowed = join(tmpdir(), `orca-guard-allowed-${process.pid}-${Date.now()}`)
  try {
    writeFileSync(allowed, 'ok')
    expect(existsSync(allowed)).toBe(true)
  } finally {
    rmSync(allowed, { force: true })
  }
})
