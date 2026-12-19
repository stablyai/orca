import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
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

  it('keeps shell syntax in the hub path, session and row inert', async () => {
    const hostile = join(base, 'h $(touch pwned); &')
    await mkdir(join(hostile, 'panels'), { recursive: true })
    const script = join(hostile, 'panels', 'echo')
    await writeFile(
      script,
      panel(`--meta) echo '{"actions":[{"key":"go","label":"Go"}]}' ;;
             --run) printf '%s\\n' "$@" ;;`)
    )
    await chmod(script, 0o755)
    const row = '`touch pwned`; touch pwned | $HOME > pwned *'
    const session = '$(touch pwned);touch pwned'
    expect(await createPanelRunner({ root: hostile }).run('echo', 'go', row, session)).toBe(
      `--run\ngo\n${row}\n--session\n${session}\n`
    )
    expect(await readdir(hostile)).toEqual(['panels'])
  })

  it('refuses a sibling-directory symlink and names that are not panel names', async () => {
    const hub = join(base, 'names')
    await mkdir(join(hub, 'panels'), { recursive: true })
    await mkdir(join(hub, 'panels-evil'))
    await writeFile(join(hub, 'panels-evil', 'x.sh'), panel(''))
    // Shares the `panels` string prefix without being inside the directory.
    await symlink(join(hub, 'panels-evil', 'x.sh'), join(hub, 'panels', 'sibling.sh'))
    for (const name of ['a;b.sh', 'two words.sh', '$(id).sh']) {
      await writeFile(join(hub, 'panels', name), panel(''))
    }
    const { panels, problems } = await createPanelRunner({ root: hub }).list()
    expect(panels).toEqual([])
    expect(problems).toHaveLength(4)
  })

  it('rejects output over the size cap instead of parsing a truncated part', async () => {
    const hub = join(base, 'loud')
    await mkdir(join(hub, 'panels'), { recursive: true })
    await writeFile(
      join(hub, 'panels', 'loud.sh'),
      panel(`--rows) printf 'k\\t'; head -c 3000000 /dev/zero | tr '\\0' x ;;`)
    )
    await expect(createPanelRunner({ root: hub }).rows('loud')).rejects.toMatchObject({
      kind: 'output-limit'
    })
  })
})
