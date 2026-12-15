import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hashOrcaHookTrustContent } from '../../../workspace-hooks/created-worktree-setup-trust'
import {
  buildChainedTaskFolderSetupScript,
  resolveTrustedCompanionSetupSteps
} from './companion-setup-script'
import { resolveSetupScriptRunner } from '../../../workspace-hooks/worktree-runner-script'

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

  describe('chained on Windows', () => {
    const apiStep = (script: string) => ({
      memberId: 'm-api',
      displayName: 'api',
      sourcePath: 'C:\\src\\api',
      checkoutPath: 'C:\\task\\api',
      script
    })
    const chain = (anchorScript: string, script: string, family: 'cmd' | 'posix') =>
      buildChainedTaskFolderSetupScript({
        anchorScript,
        companionSteps: [apiStep(script)],
        resolveRunner: (candidate) =>
          resolveSetupScriptRunner('C:\\task\\web', candidate, undefined, { family })
      })

    beforeEach(() => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    })
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('runs each repo in its own cmd subroutine', () => {
      expect(chain('echo web\nexit /b 0', 'exit /b 0', 'posix')?.split(/\r?\n/)).toEqual([
        'call :orca_setup_repo_1',
        'echo ==^> [api] Running setup script',
        'call :orca_setup_repo_2',
        'goto :eof',
        ':orca_setup_repo_1',
        'echo web',
        'exit /b 0',
        'goto :eof',
        ':orca_setup_repo_2',
        'setlocal',
        'pushd "C:\\task\\api" || exit /b 1',
        'set "ORCA_ROOT_PATH=C:\\src\\api"',
        'set "ORCA_WORKTREE_PATH=C:\\task\\api"',
        'exit /b 0',
        'popd',
        'endlocal',
        'goto :eof'
      ])
    })

    it('runs each repo in its own Git Bash subshell when every script declares a shell', () => {
      const chained = chain('#!/bin/bash -u\nexit 0', '#!/bin/bash -eo pipefail\nexit 0', 'posix')
      expect(chained?.split('\n')).toEqual([
        '#!/bin/bash -u',
        '',
        '(',
        '  :',
        'exit 0',
        ')',
        '',
        `printf '\\n==> [%s] Running setup script\\n' 'api'`,
        '(',
        `  cd '/c/task/api' || exit 1`,
        `  export ORCA_ROOT_PATH='/c/src/api'`,
        `  export ORCA_WORKTREE_PATH='/c/task/api'`,
        '  set -eo pipefail',
        '#!/bin/bash -eo pipefail',
        'exit 0',
        ')'
      ])
    })

    // Bash stops at `set -o ksharrays` (a zsh option), so a zsh companion keeps only flags bash takes.
    it('replays only the options the runner shell accepts from another shell', () => {
      const chained = chain('#!/bin/bash -e\nexit 0', '#!/bin/zsh -euo ksharrays\nexit 0', 'posix')
      expect(chained).toContain('\n  set -eu\n')
      expect(chained).not.toContain('set -euo ksharrays')
    })

    // The posix runner always runs the chain under bash, so a zsh anchor does not make zsh options safe.
    it.each([
      ['#!/bin/bash -o pipefail\nexit 0', '\n  set -o pipefail\n', true],
      ['#!/bin/zsh -o ksharrays\nexit 0', '\n  set -o ksharrays\n', false]
    ])('filters a companion %j by bash under a zsh anchor', (script, line, kept) => {
      const chained = chain('#!/bin/zsh -e\nexit 0', script, 'posix')
      expect(chained?.includes(line)).toBe(kept)
    })

    it.each([
      ['#!/bin/bash\nexit 0', 'npm install', 'posix'],
      ['npm install', '#!/bin/bash\nexit 0', 'posix'],
      ['#!/bin/bash\nexit 0', '#!/bin/bash\nexit 0', 'cmd']
    ] as const)('has the cmd runner refuse %j with %j in a %s terminal', (web, api, family) => {
      expect(chain(web, api, family)).toBe('#!')
    })
  })
})
