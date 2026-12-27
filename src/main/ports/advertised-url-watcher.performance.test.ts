// Perf contract for #82470: every website link a terminal printed announced a port change twice,
// and each announcement makes the renderer scan ports.

import { expect, it } from 'vitest'
import { AdvertisedUrlWatcher } from './advertised-url-watcher'

function watchTerminal() {
  const watcher = new AdvertisedUrlWatcher()
  watcher.bindPty('pty', 'wt')
  const announcedPorts: number[] = []
  watcher.onDidChange((event) => {
    if ('port' in event) {
      announcedPorts.push(event.port)
    }
  })
  return {
    watcher,
    announcedPorts,
    print: (text: string) => watcher.ingest('pty', `${text}\n`),
    scan: (...listeners: { port: number; pid: number }[]) =>
      watcher.reconcileWorkspaces(new Map([['wt', listeners]]))
  }
}

it('announces an external origin once, however many of its links are printed', () => {
  const { announcedPorts, print, scan } = watchTerminal()
  for (let link = 1; link <= 100; link++) {
    print(`https://github.com/stablyai/orca/pull/${link}`)
    scan({ port: 3000, pid: 7 })
    scan({ port: 3000, pid: 7 })
  }
  expect(announcedPorts).toEqual([443])
})

it('still announces a custom host on 443 again once a listener has used the port', () => {
  const { watcher, announcedPorts, print, scan } = watchTerminal()
  print('https://dev.example.test')
  scan({ port: 443, pid: 7 })
  expect(watcher.lookup('wt', 443, 7)?.origin).toBe('https://dev.example.test')
  scan()
  print('https://dev.example.test')
  expect(announcedPorts).toEqual([443, 443, 443])
})

it('still announces every reprint of a loopback server that is not listening yet', () => {
  const { announcedPorts, print, scan } = watchTerminal()
  for (let attempt = 0; attempt < 2; attempt++) {
    print('http://localhost:3000')
    scan()
    scan()
  }
  expect(announcedPorts).toEqual([3000, 3000, 3000, 3000])
})
