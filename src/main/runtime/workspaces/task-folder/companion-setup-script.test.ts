import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hashOrcaHookTrustContent } from '../../../workspace-hooks/created-worktree-setup-trust'
import {
  buildChainedTaskFolderSetupScript,
  resolveTrustedCompanionSetupSteps
} from './companion-setup-script'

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
      platform: 'darwin'
    })
    expect(combined).toContain('echo "anchor"')
    expect(combined).toContain(`cd '${webCheckout}'`)
    expect(combined).toContain(`export ORCA_ROOT_PATH='/src/acme-web'`)
    expect(combined).toContain(`export ORCA_WORKTREE_PATH='${webCheckout}'`)
    expect(combined).toContain('pnpm install')
  })

  it('falls back to companion orca.yaml when local-only policy outlives its local script (#73383)', async () => {
    const root = await makeTempDir('orca-comp-stranded-')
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
      approved: { approvedSetupHashes: [hashOrcaHookTrustContent('echo hi')] }
    })

    expect(result.steps).toEqual([
      {
        memberId: 'm-web',
        displayName: 'acme-web',
        sourcePath: '/src/acme-web',
        checkoutPath: webCheckout,
        script: 'echo hi'
      }
    ])
    expect(result.untrustedMismatch).toBeUndefined()
  })
})
