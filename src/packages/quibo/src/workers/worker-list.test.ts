import { describe, expect, it } from 'vitest'
import type { HostAgent } from '../bridge/host-contract'
import { buildWorkerList, parseWorkerName, watchWorkerList } from './worker-list'

function agent(name: string | null, status: HostAgent['status']): HostAgent {
  return {
    paneId: `p-${name}`,
    seatId: 's1',
    name,
    kind: 'claude',
    cwd: null,
    status,
    alive: true
  }
}

describe('worker list', () => {
  it('reads role and ticket from seat names and ignores other sessions', () => {
    expect(parseWorkerName('worker-abc-123-close')).toEqual({ role: 'worker', ticketId: 'ABC-123' })
    expect(parseWorkerName('tester-42')).toEqual({ role: 'tester', ticketId: '42' })
    expect(parseWorkerName('retro')).toEqual({ role: 'retro', ticketId: null })
    expect(parseWorkerName('architect')).toBeNull()
    expect(parseWorkerName('workers-abc-1')).toBeNull()
  })

  it('caps at ten, dropping idle workers before active ones', () => {
    const idle = Array.from({ length: 10 }, (_, i) => agent(`worker-a-${i}`, 'idle'))
    const list = buildWorkerList([
      ...idle,
      agent('worker-z-1', 'working'),
      agent('tester-z-2', 'blocked'),
      agent(null, 'working')
    ])
    expect(list.total).toBe(12)
    expect(list.hidden).toBe(2)
    expect(list.groups.running.map((w) => w.name)).toEqual(['worker-z-1'])
    expect(list.groups.waiting.map((w) => w.name)).toEqual(['tester-z-2'])
    expect(list.groups.idle).toHaveLength(8)
  })

  it('never stacks host reads and stays silent once stopped', async () => {
    let reads = 0
    let release = (_agents: HostAgent[]): void => {}
    const emitted: number[] = []
    const stop = watchWorkerList({
      host: {
        agents: () => {
          reads += 1
          return new Promise((resolve) => {
            release = resolve
          })
        }
      },
      onChange: (list) => emitted.push(list.total),
      onError: () => {},
      intervalMs: 1
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(reads).toBe(1)
    stop()
    release([agent('worker-a-1', 'working')])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(reads).toBe(1)
    expect(emitted).toEqual([])
  })
})
