import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createPluginChildEnv } from './plugin-child-env'
import { checkPluginPanels } from './plugin-panel-check'
import { findPluginTestFiles, runPluginTests } from './plugin-test-runner'

const ISOLATED = [
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
  'TMPDIR',
  'TMP',
  'TEMP'
]

describe('createPluginChildEnv', () => {
  it('replaces every home and temp folder and drops agent homes', async () => {
    const inherited: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      HOME: '/Users/someone',
      USERPROFILE: '/Users/someone',
      CODEX_HOME: '/Users/someone/.codex',
      ORCA_CODEX_HOME: '/Users/someone/.codex',
      ORCA_USER_DATA_PATH: '/Users/someone/Library/Application Support/orca',
      CLAUDE_CONFIG_DIR: '/Users/someone/.claude',
      KIRO_HOME: '/Users/someone/.kiro',
      DSH_HOME: '/Users/someone/.dsh',
      XDG_CONFIG_HOME: '/Users/someone/.config',
      TMPDIR: '/tmp/real',
      ORCA_PLUGIN_TEST_ROOT: '/plugin'
    }
    const child = await createPluginChildEnv(inherited)
    const root = dirname(child.env.HOME ?? '')
    try {
      for (const name of ISOLATED) {
        expect(child.env[name]?.startsWith(root + sep), name).toBe(true)
        expect(existsSync(child.env[name] ?? ''), name).toBe(true)
      }
      for (const name of [
        'CODEX_HOME',
        'CLAUDE_CONFIG_DIR',
        'KIRO_HOME',
        'DSH_HOME',
        'ORCA_CODEX_HOME',
        'ORCA_USER_DATA_PATH',
        'ORCA_PLUGIN_TEST_ROOT'
      ]) {
        expect(child.env[name], name).toBeUndefined()
      }
      expect(child.env.PATH).toBe('/usr/bin')
      if (process.platform === 'win32') {
        expect(`${child.env.HOMEDRIVE ?? ''}${child.env.HOMEPATH ?? ''}`).toBe(child.env.HOME)
      }
    } finally {
      await child.cleanup()
    }
    expect(existsSync(root)).toBe(false)
  })
})

const CHECK_WORKER = `import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export default async function activate() {
  writeFileSync(
    join(process.env.ORCA_PLUGIN_TEST_ROOT, 'child-env.json'),
    JSON.stringify({
      home: process.env.HOME,
      tmpdir: process.env.TMPDIR ?? process.env.TMP ?? process.env.TEMP,
      codex: process.env.CODEX_HOME ?? null
    })
  )
}
`

const CHECK_PANEL = `import { Stack, Text } from 'orca'

export default function Panel() {
  return (
    <Stack>
      <Text>env probe</Text>
    </Stack>
  )
}
`

const CHECK_MANIFEST = {
  manifestVersion: 2,
  id: 'env-probe',
  name: 'Env probe',
  version: '0.1.0',
  description: 'Reads the env the check child runs with',
  engines: { orca: '>=1.4.246' },
  execution: 'trusted-worker',
  pluginApi: 1,
  main: 'src/worker.ts',
  contributes: {
    panels: [
      { id: 'probe', title: 'Probe', icon: 'blocks', entry: 'src/panel.tsx', ui: 'components' }
    ]
  }
}

const TEST_PROBE = `import { test } from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

test('records the env the runner gave it', () => {
  writeFileSync(
    join(process.env.ORCA_PLUGIN_TEST_ROOT, 'test-env.json'),
    JSON.stringify({
      home: process.env.HOME,
      tmpdir: process.env.TMPDIR ?? process.env.TMP ?? process.env.TEMP,
      codex: process.env.CODEX_HOME ?? null
    })
  )
})
`

describe('plugin child env', () => {
  it('runs the check child with a throwaway home and no CODEX_HOME', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-plugin-check-child-'))
    vi.stubEnv('CODEX_HOME', '/real/codex-home')
    try {
      await mkdir(join(dir, 'src'), { recursive: true })
      await writeFile(join(dir, 'orca-plugin.json'), JSON.stringify(CHECK_MANIFEST))
      await writeFile(join(dir, 'src', 'worker.ts'), CHECK_WORKER)
      await writeFile(join(dir, 'src', 'panel.tsx'), CHECK_PANEL)
      const [check] = await checkPluginPanels(dir, { appRoot: process.cwd() })
      expect(check?.issues).toEqual([])
      const seen = JSON.parse(await readFile(join(dir, 'child-env.json'), 'utf8'))
      expect(seen.home).not.toBe(process.env.HOME)
      expect(seen.tmpdir?.startsWith(dirname(seen.home ?? '') + sep)).toBe(true)
      expect(seen.codex).toBeNull()
    } finally {
      vi.unstubAllEnvs()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('runs plugin tests with a throwaway home and no CODEX_HOME', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-plugin-test-child-'))
    vi.stubEnv('CODEX_HOME', '/real/codex-home')
    try {
      await writeFile(join(dir, 'probe.test.mjs'), TEST_PROBE)
      const files = await findPluginTestFiles(dir)
      const result = await runPluginTests({
        dir,
        files,
        appRoot: process.cwd(),
        quietStdout: true
      })
      expect(result.code).toBe(0)
      const seen = JSON.parse(await readFile(join(dir, 'test-env.json'), 'utf8'))
      expect(seen.home).not.toBe(process.env.HOME)
      expect(seen.tmpdir?.startsWith(dirname(seen.home ?? '') + sep)).toBe(true)
      expect(seen.codex).toBeNull()
    } finally {
      vi.unstubAllEnvs()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('removes the throwaway folder when the child cannot start', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'orca-plugin-tmp-'))
    const dir = await mkdtemp(join(tmpdir(), 'orca-plugin-test-child-'))
    vi.stubEnv('TMPDIR', tmp)
    vi.stubEnv('TMP', tmp)
    vi.stubEnv('TEMP', tmp)
    try {
      await writeFile(join(dir, 'probe.test.mjs'), TEST_PROBE)
      await expect(
        runPluginTests({
          dir,
          files: ['probe.test.mjs'],
          appRoot: process.cwd(),
          quietStdout: true,
          node: { program: join(dir, 'missing-node'), env: {}, source: 'system', version: '24.0.0' }
        })
      ).rejects.toThrow()
      expect(await readdir(tmp)).toEqual([])
    } finally {
      vi.unstubAllEnvs()
      await rm(tmp, { recursive: true, force: true })
      await rm(dir, { recursive: true, force: true })
    }
  })
})
