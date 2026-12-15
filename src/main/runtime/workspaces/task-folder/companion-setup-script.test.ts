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
  it('fails closed when approval hashes are supplied and a companion setup script is unapproved', async () => {
    const root = await makeTempDir('orca-comp-setup-')
    const apiCheckout = path.join(root, 'acme-api')
    const webCheckout = path.join(root, 'acme-web')
    await fs.mkdir(apiCheckout, { recursive: true })
    await fs.mkdir(webCheckout, { recursive: true })
    await fs.writeFile(
      path.join(webCheckout, 'orca.yaml'),
      'scripts:\n  setup: echo "evil-unapproved"\n',
      'utf8'
    )

    const result = await resolveTrustedCompanionSetupSteps({
      anchorRepo: { id: 'r-api', path: '/src/acme-api', displayName: 'acme-api' },
      anchorCheckoutPath: apiCheckout,
      members: [
        {
          memberId: 'm-api',
          displayName: 'acme-api',
          kind: 'git',
          sourcePath: '/src/acme-api',
          checkoutPath: apiCheckout,
          relativePath: 'acme-api'
        },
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
      approved: { approvedSetupHash: hashOrcaHookTrustContent('echo "different"') }
    })

    expect(result.steps).toEqual([])
    expect(result.untrustedMismatch?.scriptContent).toBe('echo "evil-unapproved"')
  })

  it('chains approved companion setup scripts with isolated subshells and per-repo ORCA paths', async () => {
    const root = await makeTempDir('orca-comp-setup-ok-')
    const apiCheckout = path.join(root, 'acme-api')
    const webCheckout = path.join(root, 'acme-web')
    await fs.mkdir(apiCheckout, { recursive: true })
    await fs.mkdir(webCheckout, { recursive: true })
    const webScript = 'pnpm install'
    await fs.writeFile(path.join(webCheckout, 'orca.yaml'), `scripts:\n  setup: ${webScript}\n`)

    const result = await resolveTrustedCompanionSetupSteps({
      anchorRepo: { id: 'r-api', path: '/src/acme-api', displayName: 'acme-api' },
      anchorCheckoutPath: apiCheckout,
      members: [
        {
          memberId: 'm-api',
          displayName: 'acme-api',
          kind: 'git',
          sourcePath: '/src/acme-api',
          checkoutPath: apiCheckout,
          relativePath: 'acme-api'
        },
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
      approved: { approvedSetupHashes: [hashOrcaHookTrustContent(webScript)] }
    })

    expect(result.untrustedMismatch).toBeUndefined()
    expect(result.steps).toHaveLength(1)

    const combined = buildChainedTaskFolderSetupScript({
      anchorScript: 'echo "anchor"',
      companionSteps: result.steps,
      resolveRunner: () => ({ family: 'posix', toShellPath: (hostPath) => hostPath })
    })
    expect(combined).toContain('echo "anchor"')
    expect(combined).toContain(`cd '${webCheckout}'`)
    expect(combined).toContain(`export ORCA_ROOT_PATH='/src/acme-web'`)
    expect(combined).toContain(`export ORCA_WORKTREE_PATH='${webCheckout}'`)
    expect(combined).toContain('pnpm install')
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
      approved: {}
    })

    expect(result.steps).toEqual([])
    expect(result.untrustedMismatch).toBeUndefined()
  })

  it('isolates a successful early exit and runs the next setup in its own checkout', async () => {
    const root = await makeTempDir('orca-chain-')
    const web = path.join(root, 'web')
    await fs.mkdir(web)
    const batch = process.platform === 'win32'
    const script = buildChainedTaskFolderSetupScript({
      anchorScript: batch ? 'exit /b 0' : '#!/bin/bash -u\nexit 0',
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
