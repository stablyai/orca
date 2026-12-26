import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import type pg from 'pg'
import { absorbPostgresClientErrors } from './cloud-database.js'

afterEach(() => vi.restoreAllMocks())

it('survives a connection lost while a request holds it', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const pool = new EventEmitter()
  absorbPostgresClientErrors(pool as unknown as Pick<pg.Pool, 'on'>, 'push')
  const client = new EventEmitter()
  pool.emit('connect', client)
  expect(() => client.emit('error', Object.assign(new Error('gone'), { code: '57P01' }))).not.toThrow()
  expect(warn).toHaveBeenCalledWith('[orca-push] PostgreSQL client failed: 57P01 gone')
})
