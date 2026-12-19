import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createHerdrAdapter,
  herdrSessionFromSocket,
  parseHerdrAgents,
  parseHerdrSeats
} from './herdr'

describe('herdr adapter parsing', () => {
  it('maps agent records, tolerating unnamed agents and unknown statuses', () => {
    const stdout = JSON.stringify({
      id: 'cli:agent:list',
      result: {
        type: 'agent_list',
        agents: [
          {
            pane_id: 'w1:p1',
            workspace_id: 'w1',
            agent: 'claude',
            name: 'builder',
            cwd: '/repo',
            foreground_cwd: '/repo/sub',
            agent_status: 'working'
          },
          { pane_id: 'w2:p3', workspace_id: 'w2', cwd: 'C:\\repo', agent_status: 'sleeping' }
        ]
      }
    })
    expect(parseHerdrAgents(stdout)).toEqual([
      {
        paneId: 'w1:p1',
        seatId: 'w1',
        name: 'builder',
        kind: 'claude',
        cwd: '/repo/sub',
        status: 'working',
        alive: true
      },
      {
        paneId: 'w2:p3',
        seatId: 'w2',
        name: null,
        kind: null,
        cwd: 'C:\\repo',
        status: 'unknown',
        alive: true
      }
    ])
  })

  it('maps workspaces to seats and rejects a changed shape', () => {
    const stdout = JSON.stringify({
      result: {
        workspaces: [{ workspace_id: 'w1', label: 'demo', pane_count: 2, focused: true }]
      }
    })
    expect(parseHerdrSeats(stdout)).toEqual([
      { id: 'w1', label: 'demo', paneCount: 2, focused: true }
    ])
    expect(() => parseHerdrSeats('{"result":{}}')).toThrow(/workspace list/)
  })

  it('reads the session name from the socket path on either separator', () => {
    expect(herdrSessionFromSocket('/home/a/.config/herdr/sessions/qa/herdr.sock')).toBe('qa')
    expect(herdrSessionFromSocket('C:\\Users\\a\\herdr\\sessions\\qa\\herdr.sock')).toBe('qa')
    expect(herdrSessionFromSocket('/home/a/.config/herdr/herdr.sock')).toBeNull()
  })

  it('refuses option-like arguments before spawning', async () => {
    const host = createHerdrAdapter({ program: 'quibo-no-such-herdr' })
    const refused = { kind: 'invalid-argument' }
    await expect(host.focus('--help')).rejects.toMatchObject(refused)
    await expect(host.tell('', 'hi')).rejects.toMatchObject(refused)
    await expect(host.start({ paneId: 'w1:p1', name: 'Bad Name', args: [] })).rejects.toMatchObject(
      refused
    )
  })

  it('passes message text to herdr verbatim, never through a shell', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'quibo-argv-'))
    const record = path.join(dir, 'argv.json').replaceAll('\\', '/')
    // Node stands in for herdr: the preload records argv and exits.
    const preload = path.join(dir, 'record.cjs').replaceAll('\\', '/')
    await writeFile(
      preload,
      `require('fs').writeFileSync(${JSON.stringify(record)}, JSON.stringify(process.argv.slice(2)));process.exit(0)`
    )
    const env = { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(preload)}` }
    const text = `-x "q" 'q'; $(exit 1) \`exit 1\` | & > %PATH% $HOME\nsecond line`
    try {
      await createHerdrAdapter({ program: process.execPath, env }).tell('w1:p1', text)
      expect(JSON.parse(await readFile(record, 'utf8'))).toEqual(['prompt', 'w1:p1', text])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
