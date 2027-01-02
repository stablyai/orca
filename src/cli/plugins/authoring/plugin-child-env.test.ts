import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { checkPluginPanels } from './plugin-panel-check'
import { findPluginTestFiles, runPluginTests } from './plugin-test-runner'

const AGENT_ENV = [
  'CODEX_HOME',
  'CODEX_SQLITE_HOME',
  'CLAUDE_CONFIG_DIR',
  'CURSOR_CONFIG_DIR',
  'GEMINI_CLI_HOME',
  'OPENCODE_CONFIG',
  'OPENCODE_CONFIG_DIR',
  'PI_CODING_AGENT_DIR',
  'QWEN_CONFIG_DIR',
  'ORCA_CODEX_HOME'
]

const CHECK_WORKER = `import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export default async function activate() {
  writeFileSync(
    join(process.env.ORCA_PLUGIN_TEST_ROOT, 'child-env.json'),
    JSON.stringify({
      home: process.env.HOME,
      tmpdir: process.env.TMPDIR ?? process.env.TMP ?? process.env.TEMP,
      leaked: ${JSON.stringify(AGENT_ENV)}.filter((name) => process.env[name] !== undefined)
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
      leaked: ${JSON.stringify(AGENT_ENV)}.filter((name) => process.env[name] !== undefined)
    })
  )
})
`

describe('plugin child env', () => {
  it('runs the check child with a throwaway home and no agent config variables', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-plugin-check-child-'))
    AGENT_ENV.forEach((name) => vi.stubEnv(name, '/real/agent-home'))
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
      expect(seen.leaked).toEqual([])
    } finally {
      vi.unstubAllEnvs()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('runs plugin tests with a throwaway home and no agent config variables', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-plugin-test-child-'))
    AGENT_ENV.forEach((name) => vi.stubEnv(name, '/real/agent-home'))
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
      expect(seen.leaked).toEqual([])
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
