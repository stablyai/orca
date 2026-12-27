import { chmod, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { _resetAgentExecutableIdentityCache } from './agent-executable-identity'
import { verifyLocalExecutableStaticIdentity } from '../agent-executable/agent-executable-static-identity'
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
const SCAN_CHUNK_BYTES = 256 * 1024

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'orca-step-identity-'))
  tempDirs.push(dir)
  return dir
}

async function writeFakeCli(
  dir: string,
  name: string,
  lines: readonly string[],
  logPath?: string
): Promise<string> {
  if (process.platform === 'win32') {
    const filePath = path.join(dir, `${name}.cmd`)
    const escapeCmd = (line: string) => line.replace(/([&|<>^])/g, '^$1')
    const logLine = logPath ? [`echo run>>"${logPath}"`] : []
    const body = `${['@echo off', ...logLine, ...lines.map((line) => `echo ${escapeCmd(line)}`)].join('\r\n')}\r\n`
    await writeFile(filePath, body, 'utf8')
    return filePath
  }
  const filePath = path.join(dir, name)
  const logLine = logPath ? [`printf 'run\\n' >> '${logPath}'`] : []
  const body = `${['#!/bin/sh', ...logLine, ...lines.map((line) => `printf '%s\\n' '${line}'`)].join('\n')}\n`
  await writeFile(filePath, body, 'utf8')
  await chmod(filePath, 0o755)
  return filePath
}

async function readRunCount(logPath: string): Promise<number> {
  const raw = await readFile(logPath, 'utf8').catch(() => '')
  return raw.split(/\r?\n/).filter(Boolean).length
}

async function writeStaticCandidate(content: string): Promise<string> {
  const dir = await createTempDir()
  const filePath = path.join(dir, 'step-file')
  await writeFile(filePath, content, 'utf8')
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
    await expect(
      detectInstalledAgents(undefined, {
        onlyTuiAgent: 'step',
        agentCmdOverrides: { step: `"${process.execPath}" -- "${scriptPath}" -- hello` }
      })
    ).resolves.toEqual(['step'])

    // Replacing a Smallstep binary in place with Step Code changes its file stamp and flips detection.
    await writeFakeCli(dir, 'step', SMALLSTEP_LINES)
    await expect(detectInstalledAgents(undefined, { onlyTuiAgent: 'step' })).resolves.toEqual([])

    await writeFakeCli(dir, 'step', STEP_CODE_LINES)
    await expect(detectInstalledAgents(undefined, { onlyTuiAgent: 'step' })).resolves.toEqual([
      'step'
    ])
  })

  it('verifies direct executables and absolute-path wrappers statically without executing candidates', async () => {
    const dir = await createTempDir()
    const directLog = path.join(dir, 'direct.log')
    const wrapperLog = path.join(dir, 'wrapper.log')
    const directPath = await writeFakeCli(dir, 'step', STEP_CODE_LINES, directLog)
    const scriptPath = path.join(dir, 'step-wrapper.mjs')
    await writeFile(
      scriptPath,
      [
        `import { appendFileSync } from 'node:fs'`,
        `appendFileSync(${JSON.stringify(wrapperLog)}, 'run\\n')`,
        `console.log(${JSON.stringify(STEP_CODE_LINES.join('\n'))})`
      ].join('\n'),
      'utf8'
    )

    setTestPath([dir, path.dirname(process.execPath)])
    const directOverride = { step: `"${directPath}"` }
    await expect(
      detectInstalledAgents(undefined, { onlyTuiAgent: 'step', agentCmdOverrides: directOverride })
    ).resolves.toEqual(['step'])
    await expect(
      detectInstalledAgents(undefined, { onlyTuiAgent: 'step', agentCmdOverrides: directOverride })
    ).resolves.toEqual(['step'])
    await expect(readRunCount(directLog)).resolves.toBe(0)

    const wrapperOverride = { step: `"${process.execPath}" --no-warnings "${scriptPath}"` }
    await expect(
      detectInstalledAgents(undefined, { onlyTuiAgent: 'step', agentCmdOverrides: wrapperOverride })
    ).resolves.toEqual(['step'])
    await expect(
      detectInstalledAgents(undefined, { onlyTuiAgent: 'step', agentCmdOverrides: wrapperOverride })
    ).resolves.toEqual(['step'])
    await expect(readRunCount(wrapperLog)).resolves.toBe(0)
  })

  it.skipIf(process.platform === 'win32')(
    'tracks inner env wrapper executables, PATH overrides, symlink changes, and rejects unresolved inner wrappers',
    async () => {
      const binDir = await createTempDir()
      const altStepDir = await createTempDir()
      const smallstepDir = await createTempDir()
      const fakeEnvDir = await createTempDir()
      const stepTarget = await writeFakeCli(altStepDir, 'step-code-real', STEP_CODE_LINES)
      const smallstepTarget = await writeFakeCli(smallstepDir, 'smallstep-real', SMALLSTEP_LINES)
      const stepLink = path.join(binDir, 'step')
      await symlink(stepTarget, stepLink)

      // env FOO=bar step tracks inner executable swaps in both directions (including symlink repointing).
      setTestPath([binDir, '/usr/bin', '/bin'])
      const envOverride = { step: 'env FOO=bar step' }
      await expect(
        detectInstalledAgents(undefined, { onlyTuiAgent: 'step', agentCmdOverrides: envOverride })
      ).resolves.toEqual(['step'])

      await unlink(stepLink)
      await symlink(smallstepTarget, stepLink)
      await expect(
        detectInstalledAgents(undefined, { onlyTuiAgent: 'step', agentCmdOverrides: envOverride })
      ).resolves.toEqual([])

      await unlink(stepLink)
      await symlink(stepTarget, stepLink)
      await expect(
        detectInstalledAgents(undefined, { onlyTuiAgent: 'step', agentCmdOverrides: envOverride })
      ).resolves.toEqual(['step'])

      // env PATH=... step resolves and stamps the inner executable under the wrapper PATH override.
      const scopedStepDir = await createTempDir()
      await writeFakeCli(scopedStepDir, 'step', STEP_CODE_LINES)
      setTestPath([smallstepDir, '/usr/bin', '/bin'])
      const envPathOverride = { step: `env PATH="${scopedStepDir}" step` }
      await expect(
        detectInstalledAgents(undefined, {
          onlyTuiAgent: 'step',
          agentCmdOverrides: envPathOverride
        })
      ).resolves.toEqual(['step'])

      await writeFakeCli(scopedStepDir, 'step', SMALLSTEP_LINES)
      await expect(
        detectInstalledAgents(undefined, {
          onlyTuiAgent: 'step',
          agentCmdOverrides: envPathOverride
        })
      ).resolves.toEqual([])

      // An env wrapper whose inner executable cannot be resolved is rejected and never falls back to the env binary.
      const envLog = path.join(fakeEnvDir, 'env.log')
      const fakeEnvPath = await writeFakeCli(fakeEnvDir, 'env', STEP_CODE_LINES, envLog)
      const unresolvableInner = { step: `"${fakeEnvPath}" FOO=bar missing-inner-step` }
      await expect(
        detectInstalledAgents(undefined, {
          onlyTuiAgent: 'step',
          agentCmdOverrides: unresolvableInner
        })
      ).resolves.toEqual([])
      await expect(
        detectInstalledAgents(undefined, {
          onlyTuiAgent: 'step',
          agentCmdOverrides: unresolvableInner
        })
      ).resolves.toEqual([])
      await expect(readRunCount(envLog)).resolves.toBe(0)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'proves no candidate process runs during passive detection',
    async () => {
      const dir = await createTempDir()
      const logPath = path.join(dir, 'probe.log')
      await writeFakeCli(dir, 'step', STEP_CODE_LINES, logPath)
      setTestPath([dir])

      await expect(
        detectInstalledAgents(undefined, {
          onlyTuiAgent: 'step',
          agentCmdOverrides: { step: 'STEP_CODING_AGENT_DIR=/tmp/step-code-override step' }
        })
      ).resolves.toEqual(['step'])
      await expect(readRunCount(logPath)).resolves.toBe(0)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'tracks Node env-file dependencies for runtime and env wrappers',
    async () => {
      const dir = await createTempDir()
      const scriptPath = path.join(dir, 'step-wrapper.mjs')
      await writeFile(
        scriptPath,
        `console.log(${JSON.stringify(STEP_CODE_LINES.join('\n'))})\n`,
        'utf8'
      )
      setTestPath([dir, path.dirname(process.execPath), '/usr/bin', '/bin'])

      const directEnvFile = path.join(dir, 'direct.env')
      const directOverride = {
        step: `"${process.execPath}" --env-file "${directEnvFile}" "${scriptPath}"`
      }
      await expect(
        detectInstalledAgents(undefined, {
          onlyTuiAgent: 'step',
          agentCmdOverrides: directOverride
        })
      ).resolves.toEqual([])
      await writeFile(directEnvFile, '\n', 'utf8')
      await expect(
        detectInstalledAgents(undefined, {
          onlyTuiAgent: 'step',
          agentCmdOverrides: directOverride
        })
      ).resolves.toEqual(['step'])

      const wrappedEnvFile = path.join(dir, 'wrapped.env')
      const wrappedOverride = {
        step: `env FOO=bar "${process.execPath}" --env-file "${wrappedEnvFile}" "${scriptPath}"`
      }
      await expect(
        detectInstalledAgents(undefined, {
          onlyTuiAgent: 'step',
          agentCmdOverrides: wrappedOverride
        })
      ).resolves.toEqual([])
      await writeFile(wrappedEnvFile, '\n', 'utf8')
      await expect(
        detectInstalledAgents(undefined, {
          onlyTuiAgent: 'step',
          agentCmdOverrides: wrappedOverride
        })
      ).resolves.toEqual(['step'])

      const optionalOverride = {
        step: `"${process.execPath}" --env-file-if-exists "${path.join(dir, 'optional-missing.env')}" "${scriptPath}"`
      }
      await expect(
        detectInstalledAgents(undefined, {
          onlyTuiAgent: 'step',
          agentCmdOverrides: optionalOverride
        })
      ).resolves.toEqual(['step'])
    }
  )

  it('accepts markers split across scan chunks and rejects late Smallstep markers and generic Pi files', async () => {
    const splitMarkers = await writeStaticCandidate(
      `${'a'.repeat(SCAN_CHUNK_BYTES - 5)}AI coding assistant${'b'.repeat(SCAN_CHUNK_BYTES)}~/.stepcode/config.toml`
    )
    await expect(
      verifyLocalExecutableStaticIdentity({ agent: 'step', executablePath: splitMarkers, env: {} })
    ).resolves.toBe(true)

    const lateSmallstep = await writeStaticCandidate(
      `${STEP_CODE_LINES.join('\n')}${'x'.repeat(SCAN_CHUNK_BYTES * 2)}plumbing for distributed systems`
    )
    await expect(
      verifyLocalExecutableStaticIdentity({ agent: 'step', executablePath: lateSmallstep, env: {} })
    ).resolves.toBe(false)

    const genericPi = await writeStaticCandidate(
      [
        'pi - AI coding assistant with read, bash, edit, write tools',
        '  --provider <name>              Provider name (default: step)'
      ].join('\n')
    )
    await expect(
      verifyLocalExecutableStaticIdentity({ agent: 'step', executablePath: genericPi, env: {} })
    ).resolves.toBe(false)
  })

  it('resolves relative script paths literally without re-expanding a quoted tilde', async () => {
    const dir = await createTempDir()
    const literalDir = path.join(dir, '~')
    await mkdir(literalDir)
    await writeFile(path.join(literalDir, 'step.mjs'), STEP_CODE_LINES.join('\n'), 'utf8')
    await expect(
      verifyLocalExecutableStaticIdentity({
        agent: 'step',
        executablePath: process.execPath,
        wrapperPrefixArgs: ['~/step.mjs'],
        env: {},
        cwd: dir
      })
    ).resolves.toBe(true)
  })

  it.skipIf(process.platform === 'win32')(
    'resolves script traversal lexically for node and through the physical filesystem for bun',
    async () => {
      const root = await createTempDir()
      const front = path.join(root, 'front')
      const realChild = path.join(root, 'real', 'child')
      await mkdir(front)
      await mkdir(realChild, { recursive: true })
      await symlink(realChild, path.join(front, 'current'), 'dir')
      await writeFile(path.join(front, 'step.mjs'), SMALLSTEP_LINES.join('\n'), 'utf8')
      await writeFile(path.join(root, 'real', 'step.mjs'), STEP_CODE_LINES.join('\n'), 'utf8')

      const script = 'front/current/../step.mjs'
      await expect(
        verifyLocalExecutableStaticIdentity({
          agent: 'step',
          executablePath: '/usr/bin/bun',
          wrapperPrefixArgs: [script],
          env: {},
          cwd: root
        })
      ).resolves.toBe(true)
      await expect(
        verifyLocalExecutableStaticIdentity({
          agent: 'step',
          executablePath: '/usr/bin/node',
          wrapperPrefixArgs: [script],
          env: {},
          cwd: root
        })
      ).resolves.toBe(false)
    }
  )
})
