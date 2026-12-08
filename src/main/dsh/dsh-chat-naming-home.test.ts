import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DSH_LAUNCH_SPEC } from './dsh-acp-launch-spec'
import { dshChatNamingHome, prepareDshNamingHome } from './dsh-chat-naming-home'
import { DSH_LEAF_TOOL_IDS } from './dsh-text-task-patch'

const dirs: string[] = []
afterEach(() => {
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

describe('dshChatNamingHome', () => {
  it('stages read-only DSH config into a disposable home, suppresses hooks only when configured, and rejects escapes', async () => {
    const root = tempDir('dsh-naming-')
    const chatHome = join(root, 'chat-dsh-home')
    const outside = join(root, 'outside')
    const taskFolder = join(root, 'task-home')
    mkdirSync(join(chatHome, 'storages'), { recursive: true })
    mkdirSync(join(chatHome, 'profiles'), { recursive: true })
    mkdirSync(join(outside, 'acp'), { recursive: true })
    mkdirSync(taskFolder, { recursive: true })

    writeFileSync(join(chatHome, '.credentials.yaml'), 'version: 1\nrefs:\n  key: secret\n')
    writeFileSync(
      join(chatHome, 'cordis.patch.yml'),
      `- insert:\n    - id: orca-agent-hooks\n      name: '@deepseek-ai/dsh-hooks-claude-code'\n`
    )
    writeFileSync(join(chatHome, 'storages', 'settings.json'), '{"theme":"dark"}\n')
    writeFileSync(join(outside, 'acp', 'cordis.patch.yml'), '- evil: true\n')
    symlinkSync(
      join(outside, 'acp'),
      join(chatHome, 'profiles', 'acp'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    expect(
      dshChatNamingHome(DSH_LAUNCH_SPEC, { variable: 'GEMINI_HOME', path: chatHome }, taskFolder)
    ).toBeNull()

    const naming = dshChatNamingHome(
      DSH_LAUNCH_SPEC,
      { variable: 'DSH_HOME', path: chatHome },
      taskFolder
    )
    expect(naming?.home).toEqual({ variable: 'DSH_HOME', path: taskFolder })

    const patchPath = join(taskFolder, 'naming.patch.json')
    const guardPath = join(taskFolder, 'naming-guard.mjs')
    expect(naming?.spec.args({ fullAccess: true, pluginDirs: [] })).toEqual([
      '--profile',
      'acp',
      '--patch',
      patchPath
    ])

    const resolvedEnv = naming!.spec.account.environment(naming!.home, {})
    expect(resolvedEnv.DSH_HOME).toBe(taskFolder)
    expect(
      naming!.spec.scrubEnvironment?.(
        { DSH_PERMISSION_MODE: 'danger-full-access', KEEP: '1' },
        { DSH_PERMISSION_MODE: 'danger-full-access' }
      )
    ).toContain('DSH_PERMISSION_MODE')

    await expect(prepareDshNamingHome(chatHome, taskFolder, guardPath, patchPath)).resolves.toBe(
      true
    )

    expect(readFileSync(join(taskFolder, '.credentials.yaml'), 'utf8')).toContain('key: secret')
    expect(readFileSync(join(taskFolder, 'storages', 'settings.json'), 'utf8')).toContain('"dark"')
    expect(existsSync(join(taskFolder, 'profiles', 'acp', 'cordis.patch.yml'))).toBe(false)
    expect(existsSync(join(chatHome, 'profiles', 'acp', 'cordis.yml'))).toBe(false)

    const patch: Record<string, unknown>[] = JSON.parse(readFileSync(patchPath, 'utf8'))
    expect(patch).toContainEqual({
      id: 'session-persistence-jsonl',
      config: { root: `${taskFolder}/sessions` }
    })
    expect(patch).toContainEqual({ id: 'session-query-sqlite', disabled: true })
    expect(patch).toContainEqual({
      id: 'storage-json',
      config: { root: `${taskFolder}/storages` }
    })
    expect(patch).toContainEqual({ id: 'orca-agent-hooks', disabled: true })
    for (const toolId of DSH_LEAF_TOOL_IDS) {
      expect(patch).toContainEqual({ id: toolId, disabled: true })
    }
    expect(patch).toContainEqual({ id: 'acp', inject: ['acpAppStartup', 'orcaNamingGuard'] })

    const cleanHome = join(root, 'clean-dsh-home')
    const cleanTask = join(root, 'clean-task')
    mkdirSync(cleanHome, { recursive: true })
    mkdirSync(cleanTask, { recursive: true })
    writeFileSync(join(cleanHome, 'cordis.patch.yml'), '[]\n')
    const cleanPatchPath = join(cleanTask, 'naming.patch.json')
    await prepareDshNamingHome(
      cleanHome,
      cleanTask,
      join(cleanTask, 'naming-guard.mjs'),
      cleanPatchPath
    )
    const cleanPatch: { id?: string }[] = JSON.parse(readFileSync(cleanPatchPath, 'utf8'))
    expect(cleanPatch.some((entry) => entry.id === 'orca-agent-hooks')).toBe(false)
  })

  it('detects quoted, flow-style, and profile-level orca-agent-hooks entries while ignoring comments', async () => {
    const cases = [
      {
        name: 'quoted-and-flow-with-js-tag',
        files: {
          'cordis.patch.yml':
            '- insert:\n    - { id: "orca-agent-hooks", handler: !!js/function \'() => {}\' }\n'
        },
        expectDisabled: true
      },
      {
        name: 'profile-level-hooks',
        files: {
          'cordis.patch.yml': '[]\n',
          [join('profiles', 'acp', 'cordis.patch.yml')]:
            "- insert:\n    - id: 'orca-agent-hooks'\n      name: '@deepseek-ai/dsh-hooks-claude-code'\n"
        },
        expectDisabled: true
      },
      {
        name: 'comment-only',
        files: {
          'cordis.patch.yml': '# - id: orca-agent-hooks\n[]\n'
        },
        expectDisabled: false
      }
    ]

    for (const testCase of cases) {
      const root = tempDir(`dsh-naming-${testCase.name}-`)
      const home = join(root, 'home')
      const task = join(root, 'task')
      mkdirSync(join(home, 'profiles', 'acp'), { recursive: true })
      mkdirSync(task, { recursive: true })
      for (const [rel, content] of Object.entries(testCase.files)) {
        writeFileSync(join(home, rel), content)
      }
      const patchPath = join(task, 'naming.patch.json')
      await prepareDshNamingHome(home, task, join(task, 'guard.mjs'), patchPath)
      const patch: Record<string, unknown>[] = JSON.parse(readFileSync(patchPath, 'utf8'))
      expect(
        patch.some((entry) => entry.id === 'orca-agent-hooks' && entry.disabled === true)
      ).toBe(testCase.expectDisabled)
    }
  })
})
