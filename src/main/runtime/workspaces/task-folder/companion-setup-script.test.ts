import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hashOrcaHookTrustContent } from '../../../workspace-hooks/created-worktree-setup-trust'
import {
  buildChainedTaskFolderSetupScript,
  resolveTrustedCompanionSetupSteps
} from './companion-setup-script'
import {
  buildPosixRunnerScript,
  buildWindowsRunnerScript
} from '../../../workspace-hooks/setup-runner-script-text'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

describe('companion-setup-script', () => {
  it('runs only a registered companion’s own approved setup and tab content', async () => {
    const root = await makeTempDir('orca-comp-setup-')
    const checkoutPath = path.join(root, 'web')
    await fs.mkdir(checkoutPath)
    const yaml = path.join(checkoutPath, 'orca.yaml')
    const config = 'scripts:\r\n  setup: echo web\r\ndefaultTabs:\r\n  - command: echo test\r\n'
    await fs.writeFile(yaml, config)
    const anchorRepo = { id: 'api', displayName: 'API', path: '/src/api' }
    const web = { id: 'web', displayName: 'Web', path: '/src/web' }
    const hash = hashOrcaHookTrustContent('echo web\n\n# defaultTabs[1]\necho test')
    const approvals = { web: { setup: { contentHash: hash, approvedAt: 1 } } }
    let granted = true
    const resolve = (repoId: string, hashes: string[] | 'all' = [hash]) =>
      resolveTrustedCompanionSetupSteps({
        anchorRepo,
        anchorCheckoutPath: path.join(root, 'api'),
        members: [
          {
            memberId: 'm-web',
            repoId: web.id,
            displayName: web.displayName,
            kind: 'git',
            sourcePath: web.path,
            checkoutPath,
            relativePath: 'web'
          }
        ],
        setupDecision: 'run',
        approvals: [{ repoId, sourcePath: web.path, hashes }],
        getCommittedTrust: () => ({
          repos: [anchorRepo, web],
          trustedOrcaHooks: granted ? approvals : {}
        })
      })
    expect((await resolve('api')).steps).toEqual([])
    expect((await resolve('web')).steps.map((step) => step.script)).toEqual(['echo web'])
    const pending = resolve('web')
    granted = false
    expect((await pending).steps).toEqual([])
    expect((await resolve('web', 'all')).steps).toEqual([])
    granted = true
    await fs.writeFile(yaml, config.replace('echo test', 'echo changed'))
    expect(await resolve('web')).toEqual({ steps: [], unapprovedMembers: ['Web'] })
  })

  it('skips companion orca.yaml when anchor policy is local-only', async () => {
    const root = await makeTempDir('orca-comp-localonly-')
    const apiCheckout = path.join(root, 'acme-api')
    const webCheckout = path.join(root, 'acme-web')
    await fs.mkdir(apiCheckout, { recursive: true })
    await fs.mkdir(webCheckout, { recursive: true })
    await fs.writeFile(path.join(webCheckout, 'orca.yaml'), 'scripts:\n  setup: echo hi\n')

    const result = await resolveTrustedCompanionSetupSteps({
      anchorRepo: {
        id: 'r-api',
        path: '/src/acme-api',
        displayName: 'acme-api',
        hookSettings: {
          mode: 'auto',
          commandSourcePolicy: 'local-only',
          scripts: { setup: '', archive: '' }
        }
      },
      anchorCheckoutPath: apiCheckout,
      members: [
        {
          memberId: 'm-web',
          displayName: 'acme-web',
          kind: 'git',
          sourcePath: '/src/acme-web',
          checkoutPath: webCheckout,
          relativePath: 'acme-web'
        }
      ],
      setupDecision: 'run',
      approvals: [],
      getCommittedTrust: () => ({ repos: [], trustedOrcaHooks: {} })
    })

    expect(result.steps).toEqual([])
    expect(result.unapprovedMembers).toBeUndefined()
  })

  it.skipIf(process.platform === 'win32')(
    'parses shell options in sequence without expanding quoted text in a chained script',
    async () => {
      const root = await makeTempDir('orca-extglob-')
      const script = buildChainedTaskFolderSetupScript({
        anchorScript: "shopt -s extglob\ncase app in !(node_modules)) echo '$HOME' >marker ;; esac",
        companionSteps: [
          { memberId: 'web', displayName: 'web', sourcePath: root, checkoutPath: root, script: ':' }
        ],
        resolveRunner: () => ({ family: 'posix', toShellPath: (value) => value })
      })
      execFileSync('bash', [], { cwd: root, input: buildPosixRunnerScript(script ?? '') })
      expect(await fs.readFile(path.join(root, 'marker'), 'utf8')).toBe('$HOME\n')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'keeps a shebang variable inside the setup step that declares it',
    async () => {
      const root = await makeTempDir('orca-shebang-env-')
      const script = buildChainedTaskFolderSetupScript({
        anchorScript:
          '#!/usr/bin/env -S ORCA_SHEBANG_VAR=0 bash -eu\necho "$ORCA_SHEBANG_VAR" >anchor',
        companionSteps: [
          {
            memberId: 'web',
            displayName: 'web',
            sourcePath: root,
            checkoutPath: root,
            script: 'echo "${ORCA_SHEBANG_VAR-unset}" >web'
          }
        ],
        resolveRunner: () => ({ family: 'posix', toShellPath: (value) => value })
      })
      execFileSync('bash', [], { cwd: root, input: buildPosixRunnerScript(script ?? '') })
      expect(await fs.readFile(path.join(root, 'anchor'), 'utf8')).toBe('0\n')
      expect(await fs.readFile(path.join(root, 'web'), 'utf8')).toBe('unset\n')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'stops a setup chain at a failed pipeline with a sh named option',
    async () => {
      const root = await makeTempDir('orca-pipefail-')
      const script = buildChainedTaskFolderSetupScript({
        anchorScript: '#!/bin/sh -o pipefail\nfalse | true\necho continued',
        companionSteps: [
          {
            memberId: 'web',
            displayName: 'web',
            sourcePath: root,
            checkoutPath: root,
            script: 'echo web'
          }
        ],
        resolveRunner: () => ({ family: 'posix', toShellPath: (value) => value })
      })
      const input = buildPosixRunnerScript(script ?? '')
      expect(() => execFileSync('bash', [], { cwd: root, input })).toThrow(
        expect.objectContaining({ status: 1 })
      )
    }
  )

  it('isolates a successful early exit and runs the next setup in its own checkout', async () => {
    const root = await makeTempDir('orca-chain-')
    const web = path.join(root, 'web')
    await fs.mkdir(web)
    const batch = process.platform === 'win32'
    const script = buildChainedTaskFolderSetupScript({
      anchorScript: batch ? 'if 1==1 exit 0' : '#!/bin/bash -u\nexit 0',
      companionSteps: [
        {
          memberId: 'web',
          displayName: 'web',
          sourcePath: root,
          checkoutPath: web,
          script: batch ? 'echo ok>installed' : 'echo "${ORCA_ANCHOR_ONLY}ok" > installed'
        }
      ],
      resolveRunner: () => ({ family: batch ? 'cmd' : 'posix', toShellPath: (value) => value })
    })
    if (!script) {
      throw new Error('Missing setup script')
    }
    if (batch) {
      await fs.writeFile(path.join(root, 'setup.cmd'), buildWindowsRunnerScript(script))
      execFileSync('cmd.exe', ['/d', '/c', 'setup.cmd'], { cwd: root, windowsHide: true })
    } else {
      execFileSync('bash', [], { cwd: root, input: buildPosixRunnerScript(script) })
    }
    expect((await fs.readFile(path.join(web, 'installed'), 'utf8')).trim()).toBe('ok')
  })
})
