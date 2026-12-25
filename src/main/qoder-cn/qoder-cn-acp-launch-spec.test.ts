import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resumesOwnedSession } from '../ai-vault/structured-sessions/history-row-ownership-lookup'
import { parseResumeInvocations } from '../ai-vault/structured-sessions/resume-invocations'
import type { StructuredProviderSessionOwnership } from '../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { QODER_CN_LAUNCH_SPEC, qoderCnInstallDirectories } from './qoder-cn-acp-launch-spec'

describe('QODER_CN_LAUNCH_SPEC', () => {
  it('resolves platform install directories and honors QODERCN_CONFIG_DIR for settings', () => {
    expect(qoderCnInstallDirectories('/home/u', 'linux')).toEqual([
      '/home/u/.local/bin',
      '/home/u/.qoder-cn/bin',
      '/home/u/.qoder-cn/entry'
    ])
    expect(qoderCnInstallDirectories('C:\\Users\\u', 'win32')).toEqual([
      'C:\\Users\\u\\.qoder-cn\\bin\\qoderclicn',
      'C:\\Users\\u\\.qoder-cn\\bin',
      'C:\\Users\\u\\.qoder-cn\\entry'
    ])

    expect(
      QODER_CN_LAUNCH_SPEC.modelConfigFiles?.({
        env: {},
        homePath: '/home/u',
        directory: '/work'
      })
    ).toEqual([join('/home/u', '.qoder-cn', 'settings.json')])
    expect(
      QODER_CN_LAUNCH_SPEC.modelConfigFiles?.({
        env: { QODERCN_CONFIG_DIR: '/custom/qoder-cn' },
        homePath: '/home/u',
        directory: '/work'
      })
    ).toEqual([join('/custom/qoder-cn', 'settings.json')])
  })

  it('guards terminal resume invocations for owned qoder-cn sessions', () => {
    const owned: StructuredProviderSessionOwnership = {
      sessionId: 'chat-1',
      workspaceId: 'wt-1',
      provider: 'qoder-cn',
      providerSessionId: 'sess-1',
      wslDistro: null,
      leaseNeverAcquired: false,
      ownerObservation: {
        claimStatus: 'released',
        handoffStage: null,
        handoffOperationId: null,
        ownerProcess: null,
        reservedSpawnToken: null,
        provenHandleLinkId: null,
        leaseDeadlineAt: 0,
        lastRenewedAt: 0,
        deathEvidence: null,
        unreconciled: false
      },
      role: 'head',
      key: {
        family: 'qoder-cn',
        id: 'sess-1',
        home: { variable: 'QODERCN_CONFIG_DIR', path: '/home/u/.qoder-cn' }
      }
    }

    const targeted = parseResumeInvocations('qoderclicn --resume sess-1')
    expect(targeted).toHaveLength(1)
    expect(targeted[0]).toMatchObject({ provider: 'qoder-cn', target: 'sess-1' })
    expect(resumesOwnedSession(targeted[0]!, owned)).toBe(true)

    const other = parseResumeInvocations('qoderclicn -r sess-2')
    expect(other).toHaveLength(1)
    expect(resumesOwnedSession(other[0]!, owned)).toBe(false)

    const targetless = parseResumeInvocations('qoderclicn --continue')
    expect(targetless).toHaveLength(1)
    expect(targetless[0]).toMatchObject({ provider: 'qoder-cn', target: null })
    expect(resumesOwnedSession(targetless[0]!, owned)).toBe(true)

    expect(parseResumeInvocations('qoderclicn --acp')).toEqual([])
  })

  it('isolates the selected discovery config in a disposable --config-dir without exposing live settings or history', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-qoder-cn-discovery-'))
    const sourceConfig = join(root, 'live-qoder-cn')
    const envConfig = join(root, 'env-qoder-cn')
    const dataDir = join(root, 'data')
    try {
      await mkdir(join(sourceConfig, '.auth'), { recursive: true })
      await mkdir(join(envConfig, '.auth'), { recursive: true })
      await writeFile(join(envConfig, 'settings.json'), '{"model":{"name":"env-model"}}')
      await writeFile(join(envConfig, '.auth', 'user'), 'env-token')
      await mkdir(join(sourceConfig, 'projects', 'secret-chat'), { recursive: true })
      if (process.platform === 'win32') {
        await writeFile(join(sourceConfig, 'settings.json'), '{"model":{"name":"auto"}}')
      } else {
        await mkdir(join(root, 'dotfiles'), { recursive: true })
        await writeFile(join(root, 'dotfiles', 'settings.json'), '{"model":{"name":"auto"}}')
        await symlink('../dotfiles/settings.json', join(sourceConfig, 'settings.json'))
        // A broken link in .auth must not abort copying sibling credentials.
        await symlink('./missing-target', join(sourceConfig, '.auth', '00-dangling'))
        await symlink('../projects', join(sourceConfig, '.auth', 'linked-history'))
        await symlink('projects', join(sourceConfig, '.models'))
      }
      await writeFile(join(sourceConfig, '.auth', 'user'), 'token-data')
      await writeFile(join(sourceConfig, '.auth', 'foo.lock'), '')
      await writeFile(join(sourceConfig, '.auth', 'state.tmp'), '')
      await writeFile(join(sourceConfig, '.auth', '.credential-transaction'), '')
      await writeFile(join(sourceConfig, 'projects', 'secret-chat', 'log.jsonl'), 'history')

      const listing = QODER_CN_LAUNCH_SPEC.modelDiscovery
      if (
        listing.kind !== 'session' ||
        !listing.createSessionFolder ||
        !listing.argsInSessionFolder
      ) {
        throw new Error('Qoder CN discovery must own a session folder and rewrite its args')
      }
      const folder = await listing.createSessionFolder(dataDir)
      try {
        const args = await listing.argsInSessionFolder(
          folder.path,
          ['--config-dir', sourceConfig, '--acp'],
          { QODERCN_CONFIG_DIR: envConfig }
        )
        const isolatedConfig = join(folder.path, 'config')
        expect(args).toEqual(['--acp', '--config-dir', isolatedConfig])
        expect((await lstat(join(isolatedConfig, 'settings.json'))).isSymbolicLink()).toBe(false)
        expect(await readFile(join(isolatedConfig, 'settings.json'), 'utf8')).toBe(
          '{"model":{"name":"auto"}}'
        )
        expect(await readFile(join(isolatedConfig, '.auth', 'user'), 'utf8')).toBe('token-data')

        const wrapperPrefix = ['--', '/opt/qoder/qoder.js', '--config-dir', sourceConfig]
        const wrappedArgs = await listing.argsInSessionFolder(
          folder.path,
          [...wrapperPrefix, '--acp'],
          { QODERCN_CONFIG_DIR: envConfig },
          { command: '/usr/bin/node', prefixArgs: wrapperPrefix }
        )
        expect(wrappedArgs).toEqual([
          '--',
          '/opt/qoder/qoder.js',
          '--acp',
          '--config-dir',
          isolatedConfig
        ])
        await expect(
          listing.argsInSessionFolder(folder.path, ['--config-dir', './relative', '--acp'], {
            QODERCN_CONFIG_DIR: envConfig
          })
        ).rejects.toThrow('absolute --config-dir')
        if (process.platform !== 'win32') {
          expect((await stat(join(isolatedConfig, '.auth', 'user'))).mode & 0o077).toBe(0)
        }
        expect(existsSync(join(isolatedConfig, '.auth', '00-dangling'))).toBe(false)
        expect(existsSync(join(isolatedConfig, '.auth', 'foo.lock'))).toBe(false)
        expect(existsSync(join(isolatedConfig, '.auth', 'state.tmp'))).toBe(false)
        expect(existsSync(join(isolatedConfig, '.auth', '.credential-transaction'))).toBe(false)
        expect(existsSync(join(isolatedConfig, 'projects'))).toBe(false)
        expect(existsSync(join(isolatedConfig, '.auth', 'linked-history'))).toBe(false)
        expect(existsSync(join(isolatedConfig, '.models'))).toBe(false)

        // Rewriting the probe copy must never mutate the live settings file.
        await writeFile(join(isolatedConfig, 'settings.json'), '{"model":{"name":"dfmodel"}}')
        expect(await readFile(join(sourceConfig, 'settings.json'), 'utf8')).toBe(
          '{"model":{"name":"auto"}}'
        )
      } finally {
        await folder.remove()
      }
      expect(existsSync(folder.path)).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
