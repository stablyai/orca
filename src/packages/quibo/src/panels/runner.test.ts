import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPanelRunner } from './runner'

const panel = (body: string): string => `#!/usr/bin/env bash\ncase "$1" in\n${body}\nesac\n`

describe.skipIf(process.platform === 'win32')('panel runner', () => {
  let base: string
  let root: string
  let engine: string

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'quibo-panels-'))
    root = join(base, 'hub')
    engine = join(base, 'engine')
    await mkdir(join(root, 'panels'), { recursive: true })
    await mkdir(join(engine, 'panels'), { recursive: true })
    const write = (dir: string, name: string, body: string) =>
      writeFile(join(dir, 'panels', name), panel(body))
    await write(engine, 'tasks.sh', `--meta) echo '{"label":"engine"}' ;;`)
    await write(engine, 'extra.sh', `--meta) echo '{"label":"Extra"}' ;;`)
    await write(
      root,
      'tasks.sh',
      `--meta) echo '{"label":"hub","cost":"claude","actions":[{"key":"go","label":"Go"}]}' ;;
       --rows) printf '%s\\t%s\\n' k "$2 $3" ;;
       --run) printf '%s|%s' "$2" "$3" ;;
       --data) sleep 30 ;;`
    )
    await write(base, '../outside.sh', `--meta) echo '{}' ;;`)
    await symlink(join(base, 'outside.sh'), join(root, 'panels', 'escape.sh'))
    await write(root, '_lib.sh', '')
    await writeFile(join(root, 'panels', 'noexec'), panel(''))
    await chmod(join(root, 'panels', 'noexec'), 0o644)
  })

  afterAll(() => rm(base, { recursive: true, force: true }))

  it('lists hub panels over engine ones and refuses anything escaping panels/', async () => {
    const runner = createPanelRunner({ root, engine })
    const { panels, problems } = await runner.list()
    expect(panels.map((entry) => [entry.name, entry.source, entry.label])).toEqual([
      ['extra', 'engine', 'Extra'],
      ['tasks', 'hub', 'hub']
    ])
    expect(problems).toHaveLength(2)
    for (const name of ['escape', '../outside', '_lib', 'noexec']) {
      await expect(runner.rows(name)).rejects.toMatchObject({ kind: 'not-found' })
    }
  })

  // Why: spawns several real scripts, which is slow on loaded CI runners.
  it('passes arguments without a shell, guards cost and ends a hung script', async () => {
    const runner = createPanelRunner({ root }, { timeoutsMs: { data: 300 } })
    expect((await runner.rows('tasks', '/a b')).rows).toEqual([
      { key: 'k', cells: ['--session /a b'] }
    ])
    expect(await runner.run('tasks', 'go', '$(id); ls')).toBe('go|$(id); ls')
    await expect(runner.run('tasks', 'drop', 'k')).rejects.toThrow('no such action')
    await expect(runner.fetch('tasks')).rejects.toMatchObject({ kind: 'cost' })
    await expect(runner.data('tasks')).rejects.toMatchObject({ kind: 'timeout' })
  }, 10_000)
})
