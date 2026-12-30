import { expect, it } from 'vitest'
import { loadPushConfig } from './config.js'

const load = (poolMax: string) =>
  loadPushConfig({
    ORCA_PUSH_PUBLIC_URL: 'https://push.example.com',
    ORCA_PUSH_FCM_PROJECT_ID: 'example-project',
    ORCA_PUSH_DATABASE_POOL_MAX: poolMax
  })

it('refuses a pool too small to keep connections for session checks and requests', () => {
  expect(() => load('2')).toThrow('ORCA_PUSH_DATABASE_POOL_MAX')
  expect(load('3').databasePoolMax).toBe(3)
})

it('takes the edge address and its secret together or not at all', () => {
  const edge = (env: NodeJS.ProcessEnv) =>
    loadPushConfig({
      ORCA_PUSH_PUBLIC_URL: 'https://push.example.com',
      ORCA_PUSH_FCM_PROJECT_ID: 'example-project',
      ...env
    }).edge
  const ORCA_PUSH_EDGE_URL = 'https://edge.example.com'
  const ORCA_PUSH_EDGE_SECRET = 's'.repeat(32)
  expect(edge({})).toBeUndefined()
  expect(edge({ ORCA_PUSH_EDGE_URL: '', ORCA_PUSH_EDGE_SECRET: '' })).toBeUndefined()
  expect(() => edge({ ORCA_PUSH_EDGE_URL })).toThrow('together')
  expect(() => edge({ ORCA_PUSH_EDGE_SECRET })).toThrow('together')
  expect(() => edge({ ORCA_PUSH_EDGE_URL, ORCA_PUSH_EDGE_SECRET: 'short' })).toThrow()
  expect(edge({ ORCA_PUSH_EDGE_URL, ORCA_PUSH_EDGE_SECRET })).toEqual({
    origin: ORCA_PUSH_EDGE_URL,
    secret: ORCA_PUSH_EDGE_SECRET
  })
})
