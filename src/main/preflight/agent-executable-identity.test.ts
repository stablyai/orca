import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { _resetAgentExecutableIdentityCache } from './agent-executable-identity'
import { detectInstalledAgents } from './installed-agent-detection'

const STEP_CODE_LINES = [
  'step - AI coding assistant with read, bash, edit, write tools',
  '  ~/.stepcode/config.toml         Settings: models, compaction, permissions'
]

const SMALLSTEP_LINES = [
  'NAME',
  '  step -- plumbing for distributed systems',
  'USAGE',
  '  step <command> [arguments]'
]

const originalPath = process.env.PATH
const originalWinPath = process.env.Path
const tempDirs: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-step-identity-'))
  tempDirs.push(dir)
  return dir
}

async function writeFakeCli(dir: string, name: string, lines: readonly string[]): Promise<string> {
  if (process.platform === 'win32') {
    const filePath = path.join(dir, `${name}.cmd`)
    const escapeCmd = (line: string) => line.replace(/([&|<>^])/g, '^$1')
    const body = `${['@echo off', ...lines.map((line) => `echo ${escapeCmd(line)}`)].join('\r\n')}\r\n`
    await writeFile(filePath, body, 'utf8')
    return filePath
  }
  const filePath = path.join(dir, name)
  const body = `${['#!/bin/sh', ...lines.map((line) => `printf '%s\\n' '${line}'`)].join('\n')}\n`
  await writeFile(filePath, body, 'utf8')
  await chmod(filePath, 0o755)
  return filePath
}

function setTestPath(dirs: readonly string[]): void {
  const joined = dirs.join(path.delimiter)
  process.env.PATH = joined
  if (process.platform === 'win32') {
    process.env.Path = joined
  }
}

afterEach(async () => {
  _resetAgentExecutableIdentityCache()
  if (originalPath === undefined) {
    delete process.env.PATH
  } else {
    process.env.PATH = originalPath
  }
  if (originalWinPath === undefined) {
    delete process.env.Path
  } else {
    process.env.Path = originalWinPath
  }
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('Step Code executable identity verification', () => {
  it('rejects Smallstep on PATH and accepts a verified Step Code binary or override', async () => {
    const smallstepDir = await createTempDir()
    const stepCodeDir = await createTempDir()
    const smallstepPath = await writeFakeCli(smallstepDir, 'step', SMALLSTEP_LINES)
    const stepCodePath = await writeFakeCli(stepCodeDir, 'step', STEP_CODE_LINES)

    setTestPath([smallstepDir])
    await expect(detectInstalledAgents(undefined, { onlyTuiAgent: 'step' })).resolves.toEqual([])

    // Explicit path override and override PATH both select verified Step Code while Smallstep is on PATH.
    await expect(
      detectInstalledAgents(undefined, {
        onlyTuiAgent: 'step',
        agentCmdOverrides: { step: `"${stepCodePath}" --model step-5` }
      })
    ).resolves.toEqual(['step'])
    await expect(
      detectInstalledAgents(undefined, {
        onlyTuiAgent: 'step',
        agentCmdOverrides: { step: `PATH="${stepCodeDir}" step` }
      })
    ).resolves.toEqual(['step'])

    // Putting Step Code first on PATH detects it, while an override pointing at Smallstep still rejects it.
    setTestPath([stepCodeDir, smallstepDir])
    await expect(detectInstalledAgents(undefined, { onlyTuiAgent: 'step' })).resolves.toEqual([
      'step'
    ])
    await expect(
      detectInstalledAgents(undefined, {
        onlyTuiAgent: 'step',
        agentCmdOverrides: { step: `"${smallstepPath}"` }
      })
    ).resolves.toEqual([])
  })

  it('supports runtime-option wrapper overrides and re-verifies when a binary changes in place', async () => {
    const dir = await createTempDir()
    const scriptPath = path.join(dir, 'step-wrapper.mjs')
    await writeFile(
      scriptPath,
      `console.log(${JSON.stringify(STEP_CODE_LINES.join('\n'))})\n`,
      'utf8'
    )

    setTestPath([dir, path.dirname(process.execPath)])
    await expect(
      detectInstalledAgents(undefined, {
        onlyTuiAgent: 'step',
        agentCmdOverrides: { step: `"${process.execPath}" --no-warnings "${scriptPath}"` }
      })
    ).resolves.toEqual(['step'])

    // Replacing a Smallstep binary in place with Step Code changes its file stamp and flips detection.
    await writeFakeCli(dir, 'step', SMALLSTEP_LINES)
    await expect(detectInstalledAgents(undefined, { onlyTuiAgent: 'step' })).resolves.toEqual([])

    await writeFakeCli(dir, 'step', [
      ...STEP_CODE_LINES,
      '  --provider <name>              Provider name (default: step)'
    ])
    await expect(detectInstalledAgents(undefined, { onlyTuiAgent: 'step' })).resolves.toEqual([
      'step'
    ])
  })
})
