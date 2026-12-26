import { expect, it } from 'vitest'
import { AdvertisedUrlWatcher } from './advertised-url-watcher'

// Regression for #82369: a terminal that only mentions a URL (cat docker-compose.yml)
// must not steal the Ports panel row from the terminal that runs the server.

function newWatcher(): AdvertisedUrlWatcher {
  return new AdvertisedUrlWatcher()
}

it('a mentioned URL from another terminal does not evict the server terminal banner', () => {
  const watcher = newWatcher()
  watcher.bindPty('pty-server', 'wt')
  watcher.bindPty('pty-reader', 'wt')
  watcher.reconcileScan(['wt'], [{ port: 3000, pid: 4242 }])
  watcher.ingest('pty-server', 'listening on http://localhost:3000\n')
  expect(watcher.lookup('wt', 3000, 4242)?.origin).toBe('http://localhost:3000')
  watcher.ingest('pty-reader', 'API_URL: http://api:3000\n')
  expect(watcher.lookup('wt', 3000, 4242)?.origin).toBe('http://localhost:3000')
})

it('the server terminal can still upgrade its own banner to a custom host', () => {
  const watcher = newWatcher()
  watcher.bindPty('pty-server', 'wt')
  watcher.reconcileScan(['wt'], [{ port: 3001 }])
  watcher.ingest('pty-server', 'http://localhost:3001\n')
  watcher.ingest('pty-server', 'https://dev.example.test:3001/\n')
  expect(watcher.lookup('wt', 3001)?.origin).toBe('https://dev.example.test:3001')
})

it('closing the server terminal releases the row to later URLs', () => {
  const watcher = newWatcher()
  watcher.bindPty('pty-server', 'wt')
  watcher.bindPty('pty-reader', 'wt')
  watcher.reconcileScan(['wt'], [{ port: 3000, pid: 4242 }])
  watcher.ingest('pty-server', 'http://localhost:3000\n')
  expect(watcher.lookup('wt', 3000, 4242)?.origin).toBe('http://localhost:3000')
  watcher.unbindPty('pty-server')
  watcher.ingest('pty-reader', 'http://api:3000\n')
  expect(watcher.lookup('wt', 3000, 4242)?.origin).toBe('http://api:3000')
})

it('a listener PID change still evicts the old banner and lets the new owner win', () => {
  const watcher = newWatcher()
  watcher.bindPty('pty-a', 'wt')
  watcher.bindPty('pty-b', 'wt')
  watcher.reconcileScan(['wt'], [{ port: 3000, pid: 4242 }])
  watcher.ingest('pty-a', 'http://localhost:3000\n')
  expect(watcher.lookup('wt', 3000, 4242)?.origin).toBe('http://localhost:3000')
  watcher.ingest('pty-b', 'http://api:3000\n')
  expect(watcher.lookup('wt', 3000, 4242)?.origin).toBe('http://localhost:3000')
  watcher.reconcileScan(['wt'], [{ port: 3000, pid: 9999 }])
  expect(watcher.lookup('wt', 3000, 9999)).toBeUndefined()
  watcher.ingest('pty-b', 'http://api:3000\n')
  expect(watcher.lookup('wt', 3000, 9999)?.origin).toBe('http://api:3000')
})
