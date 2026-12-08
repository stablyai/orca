import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_FILE_PROTECTION_RULES,
  evaluateFileProtectionPath,
  extractDotenvSecretValues,
  normalizeAgentSecretShieldConfig
} from './file-protection-rules'
import { evaluateAgentToolFileAccess } from './file-protection-tool-guard'

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('file-protection-rules', () => {
  it('enforces precedence: allow > hard > soft-scrub', () => {
    expect(
      evaluateFileProtectionPath('apps/api/.env.example', DEFAULT_FILE_PROTECTION_RULES)?.mode
    ).toBe('allow')
    expect(
      evaluateFileProtectionPath('apps/api/.env.production', DEFAULT_FILE_PROTECTION_RULES)?.mode
    ).toBe('hard')
    expect(evaluateFileProtectionPath('apps/api/.env', DEFAULT_FILE_PROTECTION_RULES)?.mode).toBe(
      'soft-scrub'
    )
    expect(
      evaluateFileProtectionPath('apps/api/.env.local', DEFAULT_FILE_PROTECTION_RULES)?.mode
    ).toBe('soft-scrub')
    expect(
      evaluateFileProtectionPath('apps/api/.env-staging', DEFAULT_FILE_PROTECTION_RULES)?.mode
    ).toBe('soft-scrub')
    expect(
      evaluateFileProtectionPath('config/my-secrets.json', DEFAULT_FILE_PROTECTION_RULES)?.mode
    ).toBe('hard')
    expect(
      evaluateFileProtectionPath('certs/server.pem', DEFAULT_FILE_PROTECTION_RULES)?.mode
    ).toBe('hard')
    expect(
      evaluateFileProtectionPath('infra/terraform.tfstate', DEFAULT_FILE_PROTECTION_RULES)?.mode
    ).toBe('hard')
    // Source code files with "secret" in the name must NOT be blocked by default rules.
    expect(
      evaluateFileProtectionPath(
        'src/main/agent-secrets/agent-secret-approval.ts',
        DEFAULT_FILE_PROTECTION_RULES
      )
    ).toBeNull()
    expect(
      evaluateFileProtectionPath('src/app.module.ts', DEFAULT_FILE_PROTECTION_RULES)
    ).toBeNull()
  })

  it('blocks direct AI file tool reads and shell reads on protected files while allowing dev/test commands', () => {
    const readEnv = evaluateAgentToolFileAccess(
      'Read',
      { file_path: '/repo/apps/api/.env' },
      DEFAULT_FILE_PROTECTION_RULES
    )
    expect(readEnv.allowed).toBe(false)
    if (!readEnv.allowed) {
      expect(readEnv.mode).toBe('soft-scrub')
    }

    const readExample = evaluateAgentToolFileAccess(
      'Read',
      { file_path: '/repo/apps/api/.env.example' },
      DEFAULT_FILE_PROTECTION_RULES
    )
    expect(readExample.allowed).toBe(true)

    const catEnv = evaluateAgentToolFileAccess(
      'Bash',
      { command: 'cat apps/api/.env | grep STRIPE' },
      DEFAULT_FILE_PROTECTION_RULES
    )
    expect(catEnv.allowed).toBe(false)

    const nodeReadEnv = evaluateAgentToolFileAccess(
      'Bash',
      { command: "node -e \"console.log(fs.readFileSync('.env', 'utf8'))\"" },
      DEFAULT_FILE_PROTECTION_RULES
    )
    expect(nodeReadEnv.allowed).toBe(false)

    // Copy, rename/move, delete, redirect, and delete_file tool must all be blocked.
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: 'cp apps/api/.env /tmp/leak.txt' },
        DEFAULT_FILE_PROTECTION_RULES
      ).allowed
    ).toBe(false)
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: 'mv apps/api/.env apps/api/.env.bak' },
        DEFAULT_FILE_PROTECTION_RULES
      ).allowed
    ).toBe(false)
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: 'rm -f apps/api/.env' },
        DEFAULT_FILE_PROTECTION_RULES
      ).allowed
    ).toBe(false)
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: 'echo FOO=bar >> apps/api/.env' },
        DEFAULT_FILE_PROTECTION_RULES
      ).allowed
    ).toBe(false)
    expect(
      evaluateAgentToolFileAccess(
        'delete_file',
        { path: '/repo/apps/api/.env' },
        DEFAULT_FILE_PROTECTION_RULES
      ).allowed
    ).toBe(false)

    // Normal app/test/service commands must keep working unobstructed in Soft + Scrub mode.
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: 'npm run start:dev' },
        DEFAULT_FILE_PROTECTION_RULES
      ).allowed
    ).toBe(true)
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: 'pnpm test:e2e --maxWorkers=2' },
        DEFAULT_FILE_PROTECTION_RULES
      ).allowed
    ).toBe(true)

    // Shell wrappers, background &, substitutions, subshells, compound keywords, and env -S must be blocked.
    for (const cmd of [
      'env cat apps/api/.env',
      "bash -c 'cat apps/api/.env'",
      'sleep 0 & cat apps/api/.env',
      'echo $(cat apps/api/.env)',
      'echo `cat apps/api/.env`',
      'if true; then cat apps/api/.env; fi',
      '(cat apps/api/.env)',
      '{ cat apps/api/.env; }',
      'function f { cat apps/api/.env; }; f',
      'coproc job { cat apps/api/.env; }',
      "env -S 'cat apps/api/.env'",
      'rm -f {.env,.env.example}',
      'cat apps/api/.e\\\nnv',
      'cat "apps/api/.e\\\nnv"'
    ]) {
      expect(
        evaluateAgentToolFileAccess('Bash', { command: cmd }, DEFAULT_FILE_PROTECTION_RULES).allowed
      ).toBe(false)
    }
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: "cat 'apps/api/.e\\\nnv'" },
        DEFAULT_FILE_PROTECTION_RULES
      ).allowed
    ).toBe(true)
  })

  it('blocks recursive shell without cwd, prefix-scoped descendants, deep incomplete scans, and directory searches', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-guard-desc-'))
    tempDirs.push(root)
    await fs.mkdir(path.join(root, 'config'), { recursive: true })
    await fs.writeFile(path.join(root, 'config', 'private.txt'), 'secret')
    await fs.mkdir(path.join(root, 'clean'), { recursive: true })
    await fs.writeFile(path.join(root, 'clean', 'ok.txt'), 'ok')
    await fs.mkdir(path.join(root, 'deep/a/b/c/d/e/f/g'), { recursive: true })
    await fs.writeFile(path.join(root, 'deep/a/b/c/d/e/f/g', '.env'), 'SECRET=1')

    const rules = [
      ...DEFAULT_FILE_PROTECTION_RULES,
      { id: 'cfg-priv', pattern: 'config/private.txt', mode: 'soft-scrub' as const, enabled: true }
    ]

    expect(evaluateAgentToolFileAccess('Bash', { command: 'rm -rf clean' }, rules).allowed).toBe(
      false
    )
    expect(
      evaluateAgentToolFileAccess('Bash', { command: 'rm -rf clean' }, rules, root).allowed
    ).toBe(true)
    expect(
      evaluateAgentToolFileAccess('Bash', { command: 'rm -r config' }, rules, root).allowed
    ).toBe(false)
    expect(
      evaluateAgentToolFileAccess('Bash', { command: 'rm -r deep' }, rules, root).allowed
    ).toBe(false)
    expect(
      evaluateAgentToolFileAccess(
        'grep_search',
        { SearchPath: path.join(root, 'config'), Query: 'secret' },
        rules,
        root
      ).allowed
    ).toBe(false)
    expect(
      evaluateAgentToolFileAccess(
        'grep_search',
        { SearchPath: path.join(root, 'clean'), Query: 'ok' },
        rules,
        root
      ).allowed
    ).toBe(true)
    expect(
      evaluateAgentToolFileAccess('Bash', { command: "rg 'TOKEN' clean" }, rules, root).allowed
    ).toBe(true)
    expect(
      evaluateAgentToolFileAccess('Bash', { command: "rg 'TOKEN' config" }, rules, root).allowed
    ).toBe(false)
    expect(
      evaluateAgentToolFileAccess('Bash', { command: 'cp -r clean new-output' }, rules, root)
        .allowed
    ).toBe(true)
    expect(
      evaluateAgentToolFileAccess('Bash', { command: 'cp -r config new-output' }, rules, root)
        .allowed
    ).toBe(false)
    expect(
      evaluateAgentToolFileAccess('Bash', { command: 'tar -czf out.tar.gz clean' }, rules, root)
        .allowed
    ).toBe(true)
    expect(
      evaluateAgentToolFileAccess('Bash', { command: 'chmod -R 755 clean' }, rules, root).allowed
    ).toBe(true)
    expect(
      evaluateAgentToolFileAccess('Bash', { command: "find clean -name '*.txt'" }, rules, root)
        .allowed
    ).toBe(true)
    expect(
      evaluateAgentToolFileAccess('Bash', { command: 'cat README.md # see .env' }, rules, root)
        .allowed
    ).toBe(true)
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: 'cat README.md # safe\ncat .env' },
        rules,
        root
      ).allowed
    ).toBe(false)
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: "printf '%s\\n' example | grep -- -rare" },
        rules,
        root
      ).allowed
    ).toBe(true)
    expect(
      evaluateAgentToolFileAccess('Bash', { command: 'grep -r -E TOKEN clean' }, rules, root)
        .allowed
    ).toBe(true)
    expect(
      evaluateAgentToolFileAccess('Bash', { command: 'grep -r -e TOKEN clean' }, rules, root)
        .allowed
    ).toBe(true)
    expect(
      evaluateAgentToolFileAccess('Bash', { command: 'cp -r --preserve config clean' }, rules, root)
        .allowed
    ).toBe(false)
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: 'tar -czf out.tar.gz -C config .' },
        rules,
        root
      ).allowed
    ).toBe(false)
    const tarStage = path.join(root, 'tar-stage')
    await fs.mkdir(path.join(tarStage, 'nested'), { recursive: true })
    await fs.mkdir(path.join(tarStage, 'secretdir'), { recursive: true })
    await fs.writeFile(path.join(tarStage, 'report.txt'), 'ok')
    await fs.writeFile(path.join(tarStage, 'nested', 'ok.txt'), 'ok')
    await fs.writeFile(path.join(tarStage, 'nested', 'private.txt'), 'secret')
    await fs.writeFile(path.join(tarStage, 'secretdir', '.env'), 'SECRET=1')
    execFileSync(
      'tar',
      ['-cf', path.join(root, 'backup.tar'), '-C', tarStage, 'report.txt', 'nested', 'secretdir'],
      { stdio: 'ignore' }
    )
    const tarRules = [
      ...rules,
      { id: 'clean-priv', pattern: 'clean/private.txt', mode: 'soft-scrub' as const, enabled: true }
    ]

    expect(
      evaluateAgentToolFileAccess('Bash', { command: 'tar -xf missing.tar -C config' }, rules, root)
        .allowed
    ).toBe(false)
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: 'tar -xf backup.tar -C clean report.txt' },
        tarRules,
        root
      ).allowed
    ).toBe(true)
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: 'tar -xf backup.tar --strip-components=1 -C clean nested/ok.txt' },
        tarRules,
        root
      ).allowed
    ).toBe(true)
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: 'tar -xf backup.tar --strip-components=1 -C clean nested/private.txt' },
        tarRules,
        root
      ).allowed
    ).toBe(false)
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: "tar -xf backup.tar --transform='s/report.txt/.env/' -C clean report.txt" },
        tarRules,
        root
      ).allowed
    ).toBe(false)
    const tarDirDecision = evaluateAgentToolFileAccess(
      'Bash',
      { command: 'tar -xf backup.tar -C clean secretdir' },
      tarRules,
      root
    )
    expect(tarDirDecision.allowed).toBe(false)
    if (!tarDirDecision.allowed) {
      expect(tarDirDecision.target).toBe('clean/secretdir/.env')
    }
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: 'tar -xf backup.tar -C clean .env' },
        rules,
        root
      ).allowed
    ).toBe(false)
    await fs.mkdir(path.join(root, 'notes #1'), { recursive: true })
    expect(
      evaluateAgentToolFileAccess('Bash', { command: 'rg TOKEN notes\\ #1' }, rules, root).allowed
    ).toBe(true)
    await fs.writeFile(path.join(root, 'notes #1', '.env'), 'SECRET=1')
    const hashDirDecision = evaluateAgentToolFileAccess(
      'Bash',
      { command: 'rg TOKEN notes\\ #1' },
      rules,
      root
    )
    expect(hashDirDecision.allowed).toBe(false)
    if (!hashDirDecision.allowed) {
      expect(hashDirDecision.target).toBe('notes #1/.env')
    }
    if (process.platform !== 'win32') {
      await fs.mkdir(path.join(root, 'logs:archive'), { recursive: true })
      await fs.writeFile(path.join(root, 'logs:archive', '.env'), 'SECRET=1')
      expect(
        evaluateAgentToolFileAccess('Bash', { command: 'cp -r logs:archive clean' }, rules, root)
          .allowed
      ).toBe(false)
    }
  })

  it('extracts secret-like values from .env while ignoring booleans, ports, and localhost URLs', () => {
    const content = [
      '# comment',
      'PORT=3000',
      'NODE_ENV=development',
      'DEBUG=true',
      'API_URL=http://localhost:3000/api',
      'STRIPE_SECRET_KEY="sk_live_998877665544332211"',
      "export DATABASE_URL='postgres://user:supersecretpass@prod.db:5432/app'",
      'SHORT=abc'
    ].join('\n')

    expect(extractDotenvSecretValues(content)).toEqual([
      'sk_live_998877665544332211',
      'postgres://user:supersecretpass@prod.db:5432/app'
    ])
  })

  it('migrates v1 shield-settings cleanly with isolatePid off by default', () => {
    const migrated = normalizeAgentSecretShieldConfig({ version: 1, enabled: true })
    expect(migrated.enabled).toBe(true)
    expect(migrated.softScrubEnabled).toBe(true)
    expect(migrated.isolatePid).toBe(false)
    expect(migrated.fileRules.length).toBeGreaterThan(0)
  })
})
